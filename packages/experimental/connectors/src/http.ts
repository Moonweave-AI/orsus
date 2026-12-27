/**
 * Default HTTP client over `fetch` and the authenticated provider API wrapper that accounts share.
 * @module @moonweaveai/orsus-experimental-connectors/http
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { ConnectorError } from './errors.ts'
import { parseJson } from './json.ts'
import type { ConnectorKind, HttpClient, HttpRequest, HttpResponse } from './types.ts'

/** Settings of {@link createFetchHttpClient}. */
export interface FetchHttpClientOptions {
  /** Deadline of one request in milliseconds. */
  readonly timeoutMs: number
  /** Largest response body kept in bytes; the client rejects a longer body. */
  readonly maxResponseBytes: number
  /** The `fetch` implementation; defaults to the platform's. */
  readonly fetch?: typeof fetch | undefined
}

/**
 * Build the production HTTP client.
 * @param options - deadline, size bound, and optional `fetch` replacement.
 * @returns a client that rejects for transport failures, deadline expiry, and oversized bodies.
 */
export function createFetchHttpClient(options: FetchHttpClientOptions): HttpClient {
  const send = options.fetch ?? fetch
  return async (request: HttpRequest): Promise<HttpResponse> => {
    const deadline = AbortSignal.timeout(options.timeoutMs)
    const signal = AbortSignal.any([request.signal, deadline])
    const host = URL.canParse(request.url) ? new URL(request.url).host : 'provider'
    let response: Response
    let body: string
    try {
      response = await send(request.url, {
        method: request.method,
        headers: { ...request.headers },
        ...request.body === undefined ? {} : { body: request.body },
        signal,
        redirect: 'error',
      })
      body = await response.text()
    } catch (error: unknown) {
      if (error instanceof ConnectorError) throw error
      if (request.signal.aborted) {
        throw new ConnectorError(`request to ${host} was cancelled`, 'CONNECTOR_PROVIDER_FAILED', { cause: error })
      }
      if (deadline.aborted) {
        throw new ConnectorError(`request to ${host} timed out after ${options.timeoutMs}ms`, 'CONNECTOR_PROVIDER_FAILED', { cause: error })
      }
      throw new ConnectorError(`could not reach ${host}; check the network connection and system proxy`, 'CONNECTOR_PROVIDER_FAILED', { cause: error })
    }
    if (Buffer.byteLength(body) > options.maxResponseBytes) {
      throw new ConnectorError('provider response exceeded the configured size limit', 'CONNECTOR_PROVIDER_FAILED')
    }
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value })
    return { status: response.status, headers, body }
  }
}

/** One call of {@link ProviderApi.call}. */
export interface ProviderCall {
  /** Operation label for error messages, such as `history.list`. */
  readonly operation: string
  /** Method. */
  readonly method: HttpRequest['method']
  /** Absolute URL. */
  readonly url: string
  /** JSON body, serialized by the API wrapper. */
  readonly json?: JsonValue | undefined
  /** Extra headers. */
  readonly headers?: Readonly<Record<string, string>> | undefined
  /** Non-2xx statuses the caller handles itself; every other error status throws. */
  readonly accept?: readonly number[] | undefined
  /** Cancels the call. */
  readonly signal: AbortSignal
}

/** The parsed outcome of one provider call. */
export interface ProviderResult {
  /** Status code. */
  readonly status: number
  /** Parsed JSON body; `undefined` for an empty or non-JSON body. */
  readonly json: JsonValue | undefined
  /** Response headers. */
  readonly headers: Readonly<Record<string, string>>
}

/** Bearer-authenticated JSON calls to one provider, reading the access token again for every call so rotation applies. */
export class ProviderApi {
  /**
   * @param kind - provider family for error messages.
   * @param http - injected client.
   * @param token - resolves the current access token; rejects `CONNECTOR_CREDENTIAL_MISSING` when unset.
   */
  constructor(
    private readonly kind: ConnectorKind,
    private readonly http: HttpClient,
    private readonly token: () => Promise<string>,
  ) {}

  /**
   * Send one authenticated call.
   * @param call - the call.
   * @returns the parsed result for a 2xx or accepted status.
   * @throws ConnectorError `CONNECTOR_PROVIDER_FAILED` for any other status; the message names the operation and status only.
   */
  async call(call: ProviderCall): Promise<ProviderResult> {
    const token = await this.token()
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...call.headers,
    }
    if (call.json !== undefined) headers['content-type'] = 'application/json'
    const response = await this.http({
      method: call.method,
      url: call.url,
      headers,
      ...call.json === undefined ? {} : { body: JSON.stringify(call.json) },
      signal: call.signal,
    })
    const ok = response.status >= 200 && response.status < 300
    if (!ok && call.accept?.includes(response.status) !== true) {
      throw new ConnectorError(`${this.kind} ${call.operation} failed with status ${response.status}`, 'CONNECTOR_PROVIDER_FAILED')
    }
    return {
      status: response.status,
      json: response.body === '' ? undefined : parseJson(response.body),
      headers: response.headers,
    }
  }
}

/**
 * Add query parameters to a URL.
 * @param base - absolute URL without the parameters.
 * @param query - parameters; an `undefined` value is skipped and an array repeats the key.
 * @returns the URL with an encoded query string.
 */
export function withQuery(base: string, query: Readonly<Record<string, string | number | readonly string[] | undefined>>): string {
  const url = new URL(base)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue
    for (const item of typeof value === 'object' ? value : [String(value)]) url.searchParams.append(key, item)
  }
  return url.toString()
}
