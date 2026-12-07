/**
 * Polite, rate-limited, read-only HTTP client shared by every science connector.
 * Enforces `GET`-only requests, per-connector spacing, response byte caps, timeouts, and 429/503 retries.
 * @module @moonweaveai/orsus-experimental-pack-science/http
 */

import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type { ScienceSpec } from './config.ts'
import { PackScienceError } from './errors.ts'
import type { ScienceConnectorId, ScienceHttpRequest, ScienceHttpResponse, ScienceTransport } from './types.ts'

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
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(new PackScienceError('request aborted', 'PACK_SCIENCE_NETWORK', { cause: signal.reason }))
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new PackScienceError('request aborted', 'PACK_SCIENCE_NETWORK', { cause: signal?.reason }))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function readCappedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel()
      throw new PackScienceError(`response exceeds maximum size of ${String(maxBytes)} bytes`, 'PACK_SCIENCE_RESPONSE_TOO_LARGE')
    }
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new PackScienceError(`response exceeds maximum size of ${String(maxBytes)} bytes`, 'PACK_SCIENCE_RESPONSE_TOO_LARGE')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

/**
 * Build a {@link ScienceTransport} over Node's global `fetch` enforcing `GET`-only and response size caps.
 * @param fetchImpl - optional `fetch` implementation; defaults to `globalThis.fetch`.
 * @returns transport usable by {@link ScienceHttpClient}.
 */
export function createFetchScienceTransport(fetchImpl: typeof fetch = globalThis.fetch): ScienceTransport {
  return {
    async send(request: ScienceHttpRequest): Promise<ScienceHttpResponse> {
      const method: string = request.method
      if (method !== 'GET') {
        throw new PackScienceError(`read-only transport refuses HTTP method "${method}"`, 'PACK_SCIENCE_UNSUPPORTED_METHOD')
      }
      let response: Response
      try {
        response = await fetchImpl(request.url, {
          method: 'GET',
          headers: request.headers,
          signal: request.signal,
          redirect: 'follow',
        })
      } catch (error: unknown) {
        throw new PackScienceError('science connector network request failed', 'PACK_SCIENCE_NETWORK', { cause: error })
      }
      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
      const body = await readCappedBody(response, request.maxBytes)
      return { status: response.status, headers, body }
    },
  }
}

function parseRetryAfterMs(header: string | undefined, nowMs: number): number | undefined {
  if (header === undefined) return undefined
  const trimmed = header.trim()
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000
  const parsed = Date.parse(trimmed)
  if (!Number.isNaN(parsed)) return Math.max(0, parsed - nowMs)
  return undefined
}

/**
 * Polite per-connector rate-limited read-only HTTP client with retry and disposal support.
 */
export class ScienceHttpClient {
  private readonly spec: ScienceSpec
  private readonly transport: ScienceTransport
  private readonly clock: Clock
  private readonly sleep: SleepFn
  private readonly queues = new Map<ScienceConnectorId, Promise<void>>()
  private readonly lastRequestAt = new Map<ScienceConnectorId, number>()
  private readonly controller = new AbortController()
  private disposed = false

  /**
   * @param options - validated spec, optional transport, clock, and sleep function.
   */
  constructor(options: ScienceHttpClientOptions) {
    this.spec = options.spec
    this.transport = options.transport ?? createFetchScienceTransport()
    this.clock = options.clock ?? systemClock
    this.sleep = options.sleep ?? abortableSleep
  }

  /**
   * Abort all in-flight requests and prevent further requests.
   * @returns resolution once active queues have settled.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.controller.abort(new PackScienceError('science connectors service disposed', 'PACK_SCIENCE_DISPOSED'))
    await Promise.allSettled([...this.queues.values()])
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
    if (this.disposed) {
      throw new PackScienceError('science connectors service has been disposed', 'PACK_SCIENCE_DISPOSED')
    }
    if (!this.spec.enabledSet.has(request.connector)) {
      throw new PackScienceError(`science connector "${request.connector}" is disabled by configuration`, 'PACK_SCIENCE_CONNECTOR_DISABLED')
    }
    const headers: Record<string, string> = {
      'user-agent': this.spec.userAgent,
      ...request.headers,
    }

    let attempt = 0
    while (true) {
      await this.waitTurn(request.connector, request.signal)
      const signal = this.combineSignal(request.signal)
      const response = await this.transport.send({
        method: 'GET',
        url: request.url,
        headers,
        signal,
        maxBytes: this.spec.maxResponseBytes,
      })
      if (response.body.byteLength > this.spec.maxResponseBytes) {
        throw new PackScienceError(
          `response from "${request.connector}" exceeds maximum size of ${String(this.spec.maxResponseBytes)} bytes`,
          'PACK_SCIENCE_RESPONSE_TOO_LARGE',
        )
      }
      if (response.status >= 200 && response.status < 300) {
        return { response, retrievedAt: this.clock.now().getTime() }
      }
      if (response.status === 404) {
        throw new PackScienceError(`resource not found in "${request.connector}" (HTTP 404)`, 'PACK_SCIENCE_NOT_FOUND')
      }
      if (response.status === 429 || response.status === 503) {
        if (attempt >= this.spec.maxRetries) {
          throw new PackScienceError(`connector "${request.connector}" rate-limited after ${String(attempt)} retries (HTTP ${String(response.status)})`, 'PACK_SCIENCE_RATE_LIMITED')
        }
        const retryAfter = parseRetryAfterMs(response.headers['retry-after'], this.clock.now().getTime())
        const backoff = Math.min(this.spec.maxBackoffMs, this.spec.baseBackoffMs * (2 ** attempt))
        const delayMs = retryAfter !== undefined ? retryAfter : backoff
        if (delayMs > this.spec.maxBackoffMs) {
          throw new PackScienceError(
            `connector "${request.connector}" requested Retry-After wait (${String(delayMs)} ms) exceeding maxBackoffMs (${String(this.spec.maxBackoffMs)} ms)`,
            'PACK_SCIENCE_RATE_LIMITED',
          )
        }
        attempt += 1
        await this.sleep(delayMs, this.combineSignal(request.signal))
        continue
      }
      throw new PackScienceError(`connector "${request.connector}" returned HTTP ${String(response.status)}`, 'PACK_SCIENCE_HTTP')
    }
  }

  private combineSignal(caller?: AbortSignal): AbortSignal {
    const signals: AbortSignal[] = [this.controller.signal, AbortSignal.timeout(this.spec.requestTimeoutMs)]
    if (caller !== undefined) signals.push(caller)
    return AbortSignal.any(signals)
  }

  private waitTurn(connector: ScienceConnectorId, signal?: AbortSignal): Promise<void> {
    const previous = this.queues.get(connector) ?? Promise.resolve()
    const spacing = this.spec.minIntervalMs[connector]
    const turn = previous.catch(() => undefined).then(async () => {
      const last = this.lastRequestAt.get(connector)
      if (last !== undefined && spacing > 0) {
        const elapsed = this.clock.now().getTime() - last
        const remaining = spacing - elapsed
        if (remaining > 0) await this.sleep(remaining, this.combineSignal(signal))
      }
      this.lastRequestAt.set(connector, this.clock.now().getTime())
    })
    const tracked = turn.finally(() => {
      if (this.queues.get(connector) === tracked) this.queues.delete(connector)
    })
    this.queues.set(connector, tracked)
    return turn
  }
}
