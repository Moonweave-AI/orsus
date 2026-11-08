/** Actor verification and read-only Relay response capture for Meta's web video tabs. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from '../../feed-descriptor.ts'
import { record } from './d01-transport.ts'

/** Probe the same retained Meta browser session used to collect the tab.
 * @param origin - Exact platform origin.
 * @param signInPath - Provider pathname pattern for a logged-out or checkpoint page.
 * @returns A stable signed-in viewer probe for the source.
 */
export function metaPageActor(origin: string, signInPath: string): FeedPageActor {
  return {
    url: origin + '/',
    async verifyActor(page) {
      return page.evaluate(async ({ origin, signInPath }) => {
        const signIn = new RegExp(signInPath)
        for (let attempt = 0; attempt < 16; attempt++) {
          if (location.origin !== origin) throw new Error('Meta account page changed')
          if (signIn.test(location.pathname)) return null
          const requireModule: unknown = Reflect.get(globalThis, 'require')
          let actor: unknown
          if (typeof requireModule === 'function') {
            try {
              const user: unknown = Reflect.apply(requireModule, undefined, ['CurrentUserInitialData'])
              actor = user && typeof user === 'object' && 'USER_ID' in user ? user.USER_ID : undefined
            } catch (error) {
              // The loader can exist before the current user module has been initialized.
              void error
            }
          }
          if (actor === '0') return null
          if (typeof actor === 'string' && /^[1-9]\d{0,24}$/.test(actor)) return actor
          await new Promise(resolve => setTimeout(resolve, 250))
        }
        throw new Error('Meta account identity unavailable')
      }, { origin, signInPath })
    },
  }
}

interface RelayTab<T> {
  readonly url: string
  readonly operation: string
  readonly documentId?: string
  readonly unavailableWhenMissing?: true
  readonly matchesVariables: (value: unknown) => boolean
  readonly parse: (data: unknown, actor: string) => T | undefined
}

function captured<T>(value: unknown, origin: string, tab: RelayTab<T>, actor: string): T | undefined {
  const response = record(value)
  if (response.method !== 'POST' || response.captureComplete !== true || response.requestBodyTruncated !== false
    || response.responseBodyTruncated !== false || typeof response.url !== 'string'
    || typeof response.requestBodyPreview !== 'string' || typeof response.responsePreview !== 'string') return undefined
  const url = URL.parse(response.url)
  if (url?.origin !== origin || !/^\/(?:api\/graphql|graphql\/query)\/?$/.test(url.pathname)) return undefined
  const request = new URLSearchParams(response.requestBodyPreview)
  const variables = request.get('variables')
  if (request.get('fb_api_req_friendly_name') !== tab.operation || (tab.documentId && request.get('doc_id') !== tab.documentId)
    || !variables || !tab.matchesVariables(JSON.parse(variables))) return undefined
  const requestActor = request.get('av')
  const browserActor = request.get('__user')
  if ((requestActor !== null && requestActor !== actor)
    || (requestActor === null && browserActor && /^[1-9]\d{0,24}$/.test(browserActor) && browserActor !== actor)) return undefined
  if (response.responseStatus === 401) throw new FeedAuthRequiredError()
  if (response.responseStatus !== 200) throw new Error('Meta tab response unavailable')
  const raw = response.responsePreview.startsWith('base64:')
    ? Buffer.from(response.responsePreview.slice(7), 'base64').toString('utf8') : response.responsePreview
  const body = raw.replace(/^for \(;;\);\s*/, '').trim()
  let decoded: unknown
  try {
    decoded = JSON.parse(body)
  } catch (error) {
    // A deferred Relay response sends its initial root on a separate line.
    if (!(error instanceof SyntaxError) || !body.includes('\n')) throw error
    decoded = JSON.parse(body.slice(0, body.indexOf('\n')))
  }
  const payload = record(decoded)
  if (Array.isArray(payload.errors) && payload.errors.length) throw new Error('Meta tab query failed')
  return tab.parse(payload.data, actor)
}

/** Observe the first native root response of the selected signed-in tab.
 * @param page - The isolated saved browser page, already navigated to the actor's origin.
 * @param probe - Account verifier for the same page.
 * @param tab - Fixed destination and the exact operation and variables used by that tab.
 * @returns Normalized results when the same actor owns the initial response and final page.
 */
export async function readMetaTab<T>(page: IPage | null, probe: FeedPageActor, tab: RelayTab<T>): Promise<T> {
  if (!page) throw new Error('Missing Meta tab page')
  const actor = await probe.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  if (!page.readNetworkCapture || !await page.startNetworkCapture?.('graphql')) throw new Error('Meta tab response capture unavailable')
  const url = new URL(tab.url)
  await page.goto(url.href)
  for (let attempt = 0; attempt < 20; attempt++) {
    const preloaded = await page.evaluate(({ url, operation, actor, documentId }) => {
      const target = new URL(url)
      if (location.origin !== target.origin || location.pathname.replace(/\/$/, '') !== target.pathname.replace(/\/$/, '')
        || location.search !== target.search) return { invalid: true }
      const prefix = `adp_${operation}RelayPreloader_`
      const preloads = new Map<string, unknown>()
      const responses = new Map<string, unknown>()
      const array = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : []
      const object = (value: unknown): Record<string, unknown> =>
        value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
      for (const script of document.querySelectorAll('script[type="application/json"][data-sjs]')) {
        const body = script.textContent
        if (!body.includes(prefix)) continue
        const root = object(JSON.parse(body))
        for (const rawRow of array(root.require)) {
          const row = array(rawRow)
          if (row[0] !== 'ScheduledServerJS' || row[1] !== 'handle') continue
          for (const argument of array(row[3])) {
            for (const rawEntry of array(object(object(argument).__bbox).require)) {
              const entry = array(rawEntry)
              const params = array(entry[3])
              if (entry[0] === 'CometPlatformRootClient' && entry[1] === 'initialize') {
                for (const rawValue of array(object(params[0]).expectedPreloaders)) {
                  const value = object(rawValue)
                  if (value.queryName === operation && value.actorID === actor && (!documentId || value.queryID === documentId)
                    && typeof value.preloaderID === 'string'
                    && value.preloaderID.startsWith(prefix)) preloads.set(value.preloaderID, value.variables)
                }
              }
              const [key, payload] = params
              const result = object(object(object(payload).__bbox).result)
              if (typeof entry[0] === 'string' && /^RelayPrefetchedStreamCache(?:@[a-f0-9]{32})?$/.test(entry[0])
                && entry[1] === 'next' && typeof key === 'string' && key.startsWith(prefix) && result.data
                && !result.path && !responses.has(key)) responses.set(key, result.data)
            }
          }
        }
      }
      return { responses: [...preloads].flatMap(([key, variables]) => responses.has(key) ? [{ variables, data: responses.get(key) }] : []) }
    }, { url: url.href, operation: tab.operation, actor, documentId: tab.documentId })
    if (preloaded.invalid) {
      if (!await probe.verifyActor(page)) throw new FeedAuthRequiredError()
      throw new Error('Meta did not open the selected tab')
    }
    let result: T | undefined
    for (const preload of preloaded.responses ?? []) {
      if (!tab.matchesVariables(preload.variables)) continue
      result = tab.parse(preload.data, actor)
      if (result !== undefined) break
    }
    if (result === undefined) {
      for (const response of await page.readNetworkCapture({ retainIncomplete: true })) {
        result = captured(response, url.origin, tab, actor)
        if (result !== undefined) break
      }
    }
    if (result !== undefined) {
      if (await probe.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
      return result
    }
    await page.sleep(0.25)
  }
  if (tab.unavailableWhenMissing) {
    if (await probe.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    throw new FeedUnavailableError('Meta native tab unavailable for the connected account')
  }
  throw new Error('Meta native tab unavailable')
}
