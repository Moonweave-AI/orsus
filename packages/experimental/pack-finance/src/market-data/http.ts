/**
 * Polite, rate-limited, read-only HTTP client shared by every finance market-data adapter.
 * Enforces `GET`-only requests on all public adapters (and read-only JSON `POST` strictly for Tushare
 * gateway queries), per-adapter request spacing, response byte caps, timeouts, and bounded 429/503 retries.
 * @module @moonweaveai/orsus-experimental-pack-finance/market-data/http
 */

import {
  ReadOnlyHttpClient,
  createReadOnlyFetchTransport,
  sleepUnlessAborted,
  type ReadOnlyHttpErrors,
} from '@moonweaveai/orsus-experimental-evidence'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type { FinanceAdapterId, FinanceSpec } from '../config.ts'
import { PackFinanceError } from '../errors.ts'
import type { FinanceHttpResponse, FinanceTransport } from './types.ts'

const FINANCE_HTTP_ERRORS: ReadOnlyHttpErrors<FinanceAdapterId> = {
  aborted: cause => new PackFinanceError('market-data request aborted', 'FINANCE_NETWORK', { cause }),
  unsupportedMethod: method => new PackFinanceError(`read-only finance transport refuses HTTP method "${method}"`, 'FINANCE_UNSUPPORTED_METHOD'),
  network: cause => new PackFinanceError('finance market-data network request failed', 'FINANCE_NETWORK', { cause }),
  bodyTooLarge: maxBytes => new PackFinanceError(`response exceeds maximum size of ${String(maxBytes)} bytes`, 'FINANCE_RESPONSE_TOO_LARGE'),
  disposing: () => new PackFinanceError('finance market-data service disposed', 'FINANCE_DISPOSED'),
  disposed: () => new PackFinanceError('finance market-data service has been disposed', 'FINANCE_DISPOSED'),
  disabled: adapter => new PackFinanceError(`finance market-data adapter "${adapter}" is disabled by configuration`, 'FINANCE_ADAPTER_DISABLED'),
  responseTooLarge: (adapter, maxBytes) => new PackFinanceError(
    `response from "${adapter}" exceeds maximum size of ${String(maxBytes)} bytes`,
    'FINANCE_RESPONSE_TOO_LARGE',
  ),
  notFound: adapter => new PackFinanceError(`resource not found in "${adapter}" (HTTP 404)`, 'FINANCE_NOT_FOUND'),
  rateLimited: (adapter, attempts, status) => new PackFinanceError(
    `adapter "${adapter}" rate-limited after ${String(attempts)} retries (HTTP ${String(status)})`,
    'FINANCE_RATE_LIMITED',
  ),
  retryAfterTooLong: (adapter, delayMs, maxBackoffMs) => new PackFinanceError(
    `adapter "${adapter}" requested Retry-After wait (${String(delayMs)} ms) exceeding maxBackoffMs (${String(maxBackoffMs)} ms)`,
    'FINANCE_RATE_LIMITED',
  ),
  http: (adapter, status) => new PackFinanceError(`adapter "${adapter}" returned HTTP ${String(status)}`, 'FINANCE_HTTP'),
}

/** Sleep callback signature used for rate-limit spacing and retry backoff. */
export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>

/** Options for {@link FinanceHttpClient}. */
export interface FinanceHttpClientOptions {
  /** Validated finance pack specification. */
  readonly spec: FinanceSpec
  /** Underlying transport; defaults to {@link createFetchFinanceTransport}. */
  readonly transport?: FinanceTransport | undefined
  /** Clock used for rate-limit spacing and retrieval timestamps; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Sleep implementation; defaults to {@link abortableSleep}. */
  readonly sleep?: SleepFn | undefined
}

/**
 * AbortSignal-aware sleep used for polite rate limiting and retry backoff.
 * @param ms - milliseconds to wait.
 * @param signal - optional abort signal.
 * @returns promise resolving after `ms` milliseconds or rejecting early on abort.
 */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return sleepUnlessAborted(ms, signal, FINANCE_HTTP_ERRORS)
}

/**
 * Build a {@link FinanceTransport} backed by Node's global `fetch`, rejecting non-read-only methods and
 * enforcing response byte caps.
 * @param fetchImpl - optional `fetch` implementation; defaults to `globalThis.fetch`.
 * @returns transport usable by {@link FinanceHttpClient}.
 */
export function createFetchFinanceTransport(fetchImpl: typeof fetch = globalThis.fetch): FinanceTransport {
  return createReadOnlyFetchTransport(fetchImpl, ['GET', 'POST'], FINANCE_HTTP_ERRORS)
}

/**
 * Polite per-adapter rate-limited read-only HTTP client with bounded retries and clean disposal.
 */
export class FinanceHttpClient {
  private readonly clock: Clock
  private readonly client: ReadOnlyHttpClient<FinanceAdapterId>

  /**
   * @param options - validated spec and optional transport, clock, and sleep overrides.
   */
  constructor(options: FinanceHttpClientOptions) {
    this.clock = options.clock ?? systemClock
    this.client = new ReadOnlyHttpClient({
      limits: options.spec,
      headers: { 'user-agent': options.spec.secUserAgent, accept: 'application/json' },
      transport: options.transport ?? createFetchFinanceTransport(),
      clock: this.clock,
      sleep: options.sleep ?? abortableSleep,
      errors: FINANCE_HTTP_ERRORS,
    })
  }

  /**
   * Return the current epoch milliseconds from the configured clock.
   * @returns current timestamp in epoch milliseconds.
   */
  nowMs(): number {
    return this.clock.now().getTime()
  }

  /**
   * Abort all in-flight market-data requests and reject subsequent calls.
   * @returns resolution once queued rate-limit waiters settle.
   */
  async dispose(): Promise<void> {
    await this.client.dispose()
  }

  /**
   * Perform a rate-limited read-only `GET` request for one adapter.
   * @param request - adapter id, URL, optional extra headers, and optional abort signal.
   * @returns HTTP response and retrieval timestamp in epoch milliseconds.
   * @throws PackFinanceError on disabled adapter, disposal, HTTP errors, size caps, or network failure.
   */
  async get(request: {
    readonly adapter: FinanceAdapterId
    readonly url: string
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<{ readonly response: FinanceHttpResponse; readonly retrievedAt: number }> {
    return this.client.request({ source: request.adapter, method: 'GET', url: request.url, headers: request.headers, signal: request.signal })
  }

  /**
   * Perform a rate-limited read-only JSON query `POST` exclusively for the gateway-routed `tushare` adapter.
   * @param request - gateway URL, JSON body, optional extra headers, and optional abort signal.
   * @returns HTTP response and retrieval timestamp in epoch milliseconds.
   * @throws PackFinanceError on disabled adapter, disposal, HTTP errors, size caps, or network failure.
   */
  async postGatewayQuery(request: {
    readonly adapter: 'tushare'
    readonly url: string
    readonly body: string
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<{ readonly response: FinanceHttpResponse; readonly retrievedAt: number }> {
    return this.client.request({
      source: request.adapter,
      method: 'POST',
      url: request.url,
      body: request.body,
      headers: { 'content-type': 'application/json', ...request.headers },
      signal: request.signal,
    })
  }
}
