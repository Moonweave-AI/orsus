/**
 * Polite, rate-limited, read-only HTTP client shared by every finance market-data adapter.
 * Enforces `GET`-only requests on all public adapters (and read-only JSON `POST` strictly for Tushare
 * gateway queries), per-adapter request spacing, response byte caps, timeouts, and bounded 429/503 retries.
 * @module @moonweaveai/cantilune-experimental-pack-finance/market-data/http
 */

import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import type { FinanceAdapterId, FinanceSpec } from '../config.ts'
import { PackFinanceError } from '../errors.ts'
import type { FinanceHttpRequest, FinanceHttpResponse, FinanceTransport } from './types.ts'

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
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted) {
    return Promise.reject(new PackFinanceError('market-data request aborted', 'FINANCE_NETWORK', { cause: signal.reason }))
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new PackFinanceError('market-data request aborted', 'FINANCE_NETWORK', { cause: signal?.reason }))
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
      throw new PackFinanceError(`response exceeds maximum size of ${String(maxBytes)} bytes`, 'FINANCE_RESPONSE_TOO_LARGE')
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
        throw new PackFinanceError(`response exceeds maximum size of ${String(maxBytes)} bytes`, 'FINANCE_RESPONSE_TOO_LARGE')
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
 * Build a {@link FinanceTransport} backed by Node's global `fetch`, rejecting non-read-only methods and
 * enforcing response byte caps.
 * @param fetchImpl - optional `fetch` implementation; defaults to `globalThis.fetch`.
 * @returns transport usable by {@link FinanceHttpClient}.
 */
export function createFetchFinanceTransport(fetchImpl: typeof fetch = globalThis.fetch): FinanceTransport {
  return {
    async send(request: FinanceHttpRequest): Promise<FinanceHttpResponse> {
      const method: string = request.method
      if (method !== 'GET' && method !== 'POST') {
        throw new PackFinanceError(`read-only finance transport refuses HTTP method "${method}"`, 'FINANCE_UNSUPPORTED_METHOD')
      }
      let response: Response
      try {
        response = await fetchImpl(request.url, {
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          signal: request.signal,
          redirect: 'follow',
        })
      } catch (error: unknown) {
        throw new PackFinanceError('finance market-data network request failed', 'FINANCE_NETWORK', { cause: error })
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
  if (/^\d+$/u.test(trimmed)) return Number(trimmed) * 1000
  const parsed = Date.parse(trimmed)
  if (!Number.isNaN(parsed)) return Math.max(0, parsed - nowMs)
  return undefined
}

/**
 * Polite per-adapter rate-limited read-only HTTP client with bounded retries and clean disposal.
 */
export class FinanceHttpClient {
  private readonly spec: FinanceSpec
  private readonly transport: FinanceTransport
  private readonly clock: Clock
  private readonly sleep: SleepFn
  private readonly queues = new Map<FinanceAdapterId, Promise<void>>()
  private readonly lastRequestAt = new Map<FinanceAdapterId, number>()
  private readonly controller = new AbortController()
  private disposed = false

  /**
   * @param options - validated spec and optional transport, clock, and sleep overrides.
   */
  constructor(options: FinanceHttpClientOptions) {
    this.spec = options.spec
    this.transport = options.transport ?? createFetchFinanceTransport()
    this.clock = options.clock ?? systemClock
    this.sleep = options.sleep ?? abortableSleep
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
    if (this.disposed) return
    this.disposed = true
    this.controller.abort(new PackFinanceError('finance market-data service disposed', 'FINANCE_DISPOSED'))
    await Promise.allSettled([...this.queues.values()])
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
    return this.execute({ ...request, method: 'GET' })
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
    return this.execute({
      adapter: request.adapter,
      method: 'POST',
      url: request.url,
      body: request.body,
      headers: { 'content-type': 'application/json', ...request.headers },
      signal: request.signal,
    })
  }

  private async execute(request: {
    readonly adapter: FinanceAdapterId
    readonly method: 'GET' | 'POST'
    readonly url: string
    readonly body?: string | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly signal?: AbortSignal | undefined
  }): Promise<{ readonly response: FinanceHttpResponse; readonly retrievedAt: number }> {
    if (this.disposed) {
      throw new PackFinanceError('finance market-data service has been disposed', 'FINANCE_DISPOSED')
    }
    if (!this.spec.enabledSet.has(request.adapter)) {
      throw new PackFinanceError(`finance market-data adapter "${request.adapter}" is disabled by configuration`, 'FINANCE_ADAPTER_DISABLED')
    }
    const headers: Record<string, string> = {
      'user-agent': this.spec.secUserAgent,
      accept: 'application/json',
      ...request.headers,
    }

    let attempt = 0
    while (true) {
      await this.waitTurn(request.adapter, request.signal)
      const signal = this.combineSignal(request.signal)
      const response = await this.transport.send({
        method: request.method,
        url: request.url,
        headers,
        body: request.body,
        signal,
        maxBytes: this.spec.maxResponseBytes,
      })
      if (response.body.byteLength > this.spec.maxResponseBytes) {
        throw new PackFinanceError(
          `response from "${request.adapter}" exceeds maximum size of ${String(this.spec.maxResponseBytes)} bytes`,
          'FINANCE_RESPONSE_TOO_LARGE',
        )
      }
      if (response.status >= 200 && response.status < 300) {
        return { response, retrievedAt: this.clock.now().getTime() }
      }
      if (response.status === 404) {
        throw new PackFinanceError(`resource not found in "${request.adapter}" (HTTP 404)`, 'FINANCE_NOT_FOUND')
      }
      if (response.status === 429 || response.status === 503) {
        if (attempt >= this.spec.maxRetries) {
          throw new PackFinanceError(
            `adapter "${request.adapter}" rate-limited after ${String(attempt)} retries (HTTP ${String(response.status)})`,
            'FINANCE_RATE_LIMITED',
          )
        }
        const retryAfter = parseRetryAfterMs(response.headers['retry-after'], this.clock.now().getTime())
        const backoff = Math.min(this.spec.maxBackoffMs, this.spec.baseBackoffMs * (2 ** attempt))
        const delayMs = retryAfter !== undefined ? retryAfter : backoff
        if (delayMs > this.spec.maxBackoffMs) {
          throw new PackFinanceError(
            `adapter "${request.adapter}" requested Retry-After wait (${String(delayMs)} ms) exceeding maxBackoffMs (${String(this.spec.maxBackoffMs)} ms)`,
            'FINANCE_RATE_LIMITED',
          )
        }
        attempt += 1
        await this.sleep(delayMs, this.combineSignal(request.signal))
        continue
      }
      throw new PackFinanceError(`adapter "${request.adapter}" returned HTTP ${String(response.status)}`, 'FINANCE_HTTP')
    }
  }

  private combineSignal(caller?: AbortSignal): AbortSignal {
    const signals: AbortSignal[] = [this.controller.signal, AbortSignal.timeout(this.spec.requestTimeoutMs)]
    if (caller !== undefined) signals.push(caller)
    return AbortSignal.any(signals)
  }

  private waitTurn(adapter: FinanceAdapterId, signal?: AbortSignal): Promise<void> {
    const previous = this.queues.get(adapter) ?? Promise.resolve()
    const spacing = this.spec.minIntervalMs[adapter]
    const turn = previous.catch(() => undefined).then(async () => {
      const last = this.lastRequestAt.get(adapter)
      if (last !== undefined && spacing > 0) {
        const elapsed = this.clock.now().getTime() - last
        const remaining = spacing - elapsed
        if (remaining > 0) await this.sleep(remaining, this.combineSignal(signal))
      }
      this.lastRequestAt.set(adapter, this.clock.now().getTime())
    })
    const tracked = turn.finally(() => {
      if (this.queues.get(adapter) === tracked) this.queues.delete(adapter)
    })
    this.queues.set(adapter, tracked)
    return turn
  }
}
