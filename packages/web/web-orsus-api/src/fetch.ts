/**
 * Orsus Fetch API provider: page Markdown through one direct request, without
 * a model request.
 * @module @moonweaveai/orsus-web-orsus-api/fetch
 */
import type { WebFetchProvider, WebFetchRequest, WebFetchResult } from '@moonweaveai/orsus-web'
import { ORSUS_WEB_API_GUIDANCE } from './search.ts'
import {
  dispatchOrsusWeb, hasOrsusWebCredential, invalidResponse, isRecord,
  type OrsusWebAuth,
} from './transport.ts'

/** Stable id the Fetch API provider registers under in the fetch registry. */
export const ORSUS_FETCH_API_PROVIDER_ID = 'orsus-fetch-api'

/** Authentication and endpoint settings snapshotted for one fetch. */
export interface OrsusFetchApiOptions extends OrsusWebAuth {
  /** API base including its path prefix; `/fetch` is appended. */
  baseURL: string
}

/**
 * Fetch page Markdown through the Orsus Fetch API. The API reports neither the
 * target's status nor a final URL, and it fails when the target yields no usable
 * content, so a success is the requested page retrieved with HTTP 200.
 */
export class OrsusFetchApiProvider implements WebFetchProvider {
  readonly id = ORSUS_FETCH_API_PROVIDER_ID

  /** @param resolveOptions - the options for the NEXT fetch, read once at each fetch's entry. */
  constructor(private readonly resolveOptions: () => OrsusFetchApiOptions) {}

  available(): boolean {
    const options = this.resolveOptions()
    return hasOrsusWebCredential(options) && URL.canParse(options.baseURL)
  }

  fetch(request: WebFetchRequest, signal?: AbortSignal): Promise<WebFetchResult> {
    const options = this.resolveOptions()
    return dispatchOrsusWeb(options, {
      endpoint: `${options.baseURL.replace(/\/+$/u, '')}/fetch`,
      body: { url: request.url },
      decode: (payload): WebFetchResult => {
        if (!isRecord(payload) || typeof payload.content !== 'string') throw invalidResponse()
        return { url: request.url, statusCode: 200, body: { kind: 'text', content: payload.content }, truncated: false }
      },
      guidance: { subject: 'Fetch', ...ORSUS_WEB_API_GUIDANCE },
    }, signal)
  }
}
