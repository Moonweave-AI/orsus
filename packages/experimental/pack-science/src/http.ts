/**
 * Polite, rate-limited, read-only HTTP client shared by every science connector.
 * Enforces `GET`-only requests, per-connector spacing, response byte caps, timeouts, and 429/503 retries.
 * @module @moonweaveai/orsus-experimental-pack-science/http
 */

import {
  ReadOnlyHttpClient,
  createReadOnlyFetchTransport,
  sleepUnlessAborted,
  type ReadOnlyHttpErrors,
} from '@moonweaveai/orsus-experimental-evidence'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type { ScienceSpec } from './config.ts'
import { PackScienceError } from './errors.ts'
import type { ScienceConnectorId, ScienceHttpResponse, ScienceTransport } from './types.ts'

const SCIENCE_HTTP_ERRORS: ReadOnlyHttpErrors<ScienceConnectorId> = {
  aborted: cause => new PackScienceError('request aborted', 'PACK_SCIENCE_NETWORK', { cause }),
  unsupportedMethod: method => new PackScienceError(`read-only transport refuses HTTP method "${method}"`, 'PACK_SCIENCE_UNSUPPORTED_METHOD'),
  network: cause => new PackScienceError('science connector network request failed', 'PACK_SCIENCE_NETWORK', { cause }),
  bodyTooLarge: maxBytes => new PackScienceError(`response exceeds maximum size of ${String(maxBytes)} bytes`, 'PACK_SCIENCE_RESPONSE_TOO_LARGE'),
  disposing: () => new PackScienceError('science connectors service disposed', 'PACK_SCIENCE_DISPOSED'),
  disposed: () => new PackScienceError('science connectors service has been disposed', 'PACK_SCIENCE_DISPOSED'),
  disabled: connector => new PackScienceError(`science connector "${connector}" is disabled by configuration`, 'PACK_SCIENCE_CONNECTOR_DISABLED'),
  responseTooLarge: (connector, maxBytes) => new PackScienceError(
    `response from "${connector}" exceeds maximum size of ${String(maxBytes)} bytes`,
    'PACK_SCIENCE_RESPONSE_TOO_LARGE',
  ),
  notFound: connector => new PackScienceError(`resource not found in "${connector}" (HTTP 404)`, 'PACK_SCIENCE_NOT_FOUND'),
  rateLimited: (connector, attempts, status) => new PackScienceError(
    `connector "${connector}" rate-limited after ${String(attempts)} retries (HTTP ${String(status)})`,
    'PACK_SCIENCE_RATE_LIMITED',
  ),
  retryAfterTooLong: (connector, delayMs, maxBackoffMs) => new PackScienceError(
    `connector "${connector}" requested Retry-After wait (${String(delayMs)} ms) exceeding maxBackoffMs (${String(maxBackoffMs)} ms)`,
    'PACK_SCIENCE_RATE_LIMITED',
  ),
  http: (connector, status) => new PackScienceError(`connector "${connector}" returned HTTP ${String(status)}`, 'PACK_SCIENCE_HTTP'),
}

/** Sleep function signature used for rate-limit spacing and retry backoff. */
export type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>

/** Options for {@link ScienceHttpClient}. */
export interface ScienceHttpClientOptions {
  /** Validated pack specification supplying spacing, timeouts, byte caps, retries, and User-Agent. */
  readonly spec: ScienceSpec
  /** Underlying transport; defaults to {@link createFetchScienceTransport}. */
  readonly transport?: ScienceTransport | undefined
  /** Time source; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Sleep implementation; defaults to an AbortSignal-aware timer. */
  readonly sleep?: SleepFn | undefined
}

/**
 * Default timer-backed sleep that settles early with an AbortError when `signal` aborts.
 * @param ms - milliseconds to wait.
 * @param signal - optional cancellation signal.
 * @returns resolution after `ms` milliseconds.
 */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return sleepUnlessAborted(ms, signal, SCIENCE_HTTP_ERRORS)
}

/**
 * Build a {@link ScienceTransport} over Node's global `fetch` enforcing `GET`-only and response size caps.
 * @param fetchImpl - optional `fetch` implementation; defaults to `globalThis.fetch`.
 * @returns transport usable by {@link ScienceHttpClient}.
 */
export function createFetchScienceTransport(fetchImpl: typeof fetch = globalThis.fetch): ScienceTransport {
  return createReadOnlyFetchTransport(fetchImpl, ['GET'], SCIENCE_HTTP_ERRORS)
}

/**
 * Polite per-connector rate-limited read-only HTTP client with retry and disposal support.
 */
export class ScienceHttpClient {
  private readonly client: ReadOnlyHttpClient<ScienceConnectorId>

  /**
   * @param options - validated spec, optional transport, clock, and sleep function.
   */
  constructor(options: ScienceHttpClientOptions) {
    this.client = new ReadOnlyHttpClient({
      limits: options.spec,
      headers: { 'user-agent': options.spec.userAgent },
      transport: options.transport ?? createFetchScienceTransport(),
      clock: options.clock ?? systemClock,
      sleep: options.sleep ?? abortableSleep,
      errors: SCIENCE_HTTP_ERRORS,
    })
  }

  /**
   * Abort all in-flight requests and prevent further requests.
   * @returns resolution once active queues have settled.
   */
  async dispose(): Promise<void> {
    await this.client.dispose()
  }

  /**
   * Perform a rate-limited read-only `GET` request for one connector.
   * @param request - connector id, target URL, extra headers, and optional cancellation signal.
   * @returns raw response bytes, headers, status, and retrieval timestamp in epoch milliseconds.
   * @throws PackScienceError on disabled connector, disposal, rate limiting, HTTP error, size overflow, or network error.
   */
  async get(request: {
    readonly connector: ScienceConnectorId
    readonly url: string
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<{ readonly response: ScienceHttpResponse; readonly retrievedAt: number }> {
    return this.client.request({ source: request.connector, method: 'GET', url: request.url, headers: request.headers, signal: request.signal })
  }
}
