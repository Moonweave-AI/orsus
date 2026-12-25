/**
 * Polite, rate-limited, read-only HTTP retrieval for evidence sources: per-source request spacing, response byte caps,
 * timeouts, bounded 429/503 retries, and the retrieval time of each response. Callers build every failure in their
 * own error class through {@link ReadOnlyHttpErrors}.
 * @module @moonweaveai/orsus-experimental-evidence/read-only-http
 */

import type { Clock } from '@moonweaveai/orsus-util-time'
import z from '@moonweaveai/schemastery'

/** Builds each failure of the read-only HTTP helpers as an error of the caller's own class. */
export interface ReadOnlyHttpErrors<Id extends string = string> {
  /**
   * A spacing or backoff wait whose signal aborted.
   * @param cause - the signal's abort reason.
   * @returns the error to reject with.
   */
  aborted(cause: unknown): Error
  /**
   * A transport request with a method outside the accepted set.
   * @param method - the refused method.
   * @returns the error to throw.
   */
  unsupportedMethod(method: string): Error
  /**
   * A `fetch` call that rejected.
   * @param cause - the `fetch` rejection.
   * @returns the error to throw.
   */
  network(cause: unknown): Error
  /**
   * A response body whose declared or streamed size exceeds the transport cap.
   * @param maxBytes - the cap in bytes.
   * @returns the error to throw.
   */
  bodyTooLarge(maxBytes: number): Error
  /**
   * The abort reason given to in-flight requests when the client is disposed.
   * @returns the abort reason.
   */
  disposing(): Error
  /**
   * A request made after disposal.
   * @returns the error to throw.
   */
  disposed(): Error
  /**
   * A request for a source that configuration disabled.
   * @param source - the requested source.
   * @returns the error to throw.
   */
  disabled(source: Id): Error
  /**
   * A transport response whose body exceeds the client cap.
   * @param source - the requested source.
   * @param maxBytes - the cap in bytes.
   * @returns the error to throw.
   */
  responseTooLarge(source: Id, maxBytes: number): Error
  /**
   * An HTTP 404 response.
   * @param source - the requested source.
   * @returns the error to throw.
   */
  notFound(source: Id): Error
  /**
   * An HTTP 429 or 503 response after every retry was used.
   * @param source - the requested source.
   * @param attempts - retries made.
   * @param status - the last HTTP status.
   * @returns the error to throw.
   */
  rateLimited(source: Id, attempts: number, status: number): Error
  /**
   * A `Retry-After` or backoff wait longer than the backoff cap.
   * @param source - the requested source.
   * @param delayMs - the requested wait in milliseconds.
   * @param maxBackoffMs - the cap in milliseconds.
   * @returns the error to throw.
   */
  retryAfterTooLong(source: Id, delayMs: number, maxBackoffMs: number): Error
  /**
   * Any other non-2xx HTTP status.
   * @param source - the requested source.
   * @param status - the HTTP status.
   * @returns the error to throw.
   */
  http(source: Id, status: number): Error
}

/** Read-only HTTP method. */
export type ReadOnlyHttpMethod = 'GET' | 'POST'

/** One request handed to a {@link ReadOnlyHttpTransport}. */
export interface ReadOnlyHttpRequest {
  /** Read-only HTTP method. */
  readonly method: ReadOnlyHttpMethod
  /** Fully resolved target URL. */
  readonly url: string
  /** HTTP request headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Optional request body. */
  readonly body?: string | undefined
  /** Combined disposal, timeout, and caller signal. */
  readonly signal: AbortSignal
  /** Maximum accepted response body size in bytes. */
  readonly maxBytes: number
}

/** Response returned by a {@link ReadOnlyHttpTransport}. */
export interface ReadOnlyHttpResponse {
  /** HTTP status code. */
  readonly status: number
  /** Lowercased HTTP response headers. */
  readonly headers: Readonly<Record<string, string>>
  /** Raw response bytes. */
  readonly body: Uint8Array
}

/** Sends one read-only HTTP request. */
export interface ReadOnlyHttpTransport {
  /**
   * Execute one read-only HTTP request.
   * @param request - normalized request.
   * @returns status, lowercased headers, and raw body bytes.
   */
  send(request: ReadOnlyHttpRequest): Promise<ReadOnlyHttpResponse>
}

/**
 * Wait `ms` milliseconds unless `signal` aborts first.
 * @param ms - milliseconds to wait; zero or less resolves at once.
 * @param signal - optional cancellation signal.
 * @param errors - builds the caller's error from the signal's abort reason.
 * @returns resolution after the wait; rejects with the built error on abort.
 */
export function sleepUnlessAborted(ms: number, signal: AbortSignal | undefined, errors: Pick<ReadOnlyHttpErrors, 'aborted'>): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(errors.aborted(signal.reason))
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(errors.aborted(signal?.reason))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function readCappedBody(response: Response, maxBytes: number, errors: Pick<ReadOnlyHttpErrors, 'bodyTooLarge'>): Promise<Uint8Array> {
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel()
      throw errors.bodyTooLarge(maxBytes)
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
        throw errors.bodyTooLarge(maxBytes)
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

/** Longest redirect chain followed for one request. */
const MAX_REDIRECTS = 10

/** Tell whether a redirect stays on the server the request was meant for; moving it from http to https does. */
function sameServer(from: URL, to: URL): boolean {
  return from.origin === to.origin || (from.hostname === to.hostname && from.protocol === 'http:' && to.protocol === 'https:')
}

/** Fetch a request, following redirects without giving its headers, which may hold an API key, to another server. */
async function fetchFollowing(fetchImpl: typeof fetch, request: ReadOnlyHttpRequest): Promise<Response> {
  let { method, body, headers } = request
  let url = request.url
  for (let hops = 0; ; hops += 1) {
    const response = await fetchImpl(url, {
      method, headers, ...(body === undefined ? {} : { body }), signal: request.signal, redirect: 'manual',
    })
    const location = response.headers.get('location')
    if (![301, 302, 303, 307, 308].includes(response.status) || location === null) return response
    await response.body?.cancel()
    if (hops === MAX_REDIRECTS) throw new Error(`more than ${String(MAX_REDIRECTS)} redirects`)
    const [from, to] = [new URL(url), new URL(location, url)]
    if (to.protocol !== 'http:' && to.protocol !== 'https:') throw new Error('redirect to an address that is not http or https')
    const keep = (kept: (name: string) => boolean): void => {
      headers = Object.fromEntries(Object.entries(headers).filter(([name]) => kept(name.toLowerCase())))
    }
    if (method === 'POST' && [301, 302, 303].includes(response.status)) {
      method = 'GET'
      body = undefined
      keep(name => !name.startsWith('content-'))
    }
    if (!sameServer(from, to)) keep(name => ['accept', 'user-agent', 'content-type'].includes(name))
    url = to.href
  }
}

/**
 * Build a {@link ReadOnlyHttpTransport} over `fetch` that refuses other methods and caps response bytes.
 * @param fetchImpl - `fetch` implementation.
 * @param methods - accepted HTTP methods.
 * @param errors - builds the caller's refused-method, network, and oversized-body errors.
 * @returns the transport.
 */
export function createReadOnlyFetchTransport(
  fetchImpl: typeof fetch,
  methods: readonly ReadOnlyHttpMethod[],
  errors: Pick<ReadOnlyHttpErrors, 'unsupportedMethod' | 'network' | 'bodyTooLarge'>,
): ReadOnlyHttpTransport {
  const accepted: ReadonlySet<string> = new Set(methods)
  return {
    async send(request) {
      const method: string = request.method
      if (!accepted.has(method)) throw errors.unsupportedMethod(method)
      let response: Response
      try {
        response = await fetchFollowing(fetchImpl, request)
      } catch (error: unknown) {
        throw errors.network(error)
      }
      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })
      const body = await readCappedBody(response, request.maxBytes, errors)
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

/** Longest configurable spacing or backoff wait in milliseconds (one hour). */
const MAX_WAIT_MS = 3_600_000

/** Longest delay a Node.js timer accepts in milliseconds. */
const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * Configuration fields of the {@link ReadOnlyHttpLimits} timeout, size, and retry limits with their defaults, for a
 * caller's schemastery config object.
 */
export const readOnlyHttpLimitFields = {
  requestTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  maxResponseBytes: z.number().step(1).min(1).default(10 * 1024 * 1024),
  maxRetries: z.number().step(1).min(0).default(3),
  baseBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(1000),
  maxBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(60_000),
}

/**
 * Normalize the base URL of a retrieval source: an http or https URL without embedded credentials or trailing slashes.
 * @param label - configuration path named in rejection messages.
 * @param raw - configured URL text; surrounding whitespace is ignored.
 * @param reject - throws the caller's configuration error with the given message.
 * @returns the normalized URL.
 */
export function normalizeHttpBaseUrl(label: string, raw: string, reject: (message: string) => never): string {
  const trimmed = raw.trim()
  if (!URL.canParse(trimmed)) reject(`${label} must be a valid http or https URL`)
  const parsed = new URL(trimmed)
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username !== '' || parsed.password !== '') {
    reject(`${label} must be an http or https URL without embedded credentials`)
  }
  return parsed.href.replace(/\/+$/u, '')
}

/** Validated limits of a {@link ReadOnlyHttpClient}. */
export interface ReadOnlyHttpLimits<Id extends string> {
  /** Sources that may be requested. */
  readonly enabledSet: ReadonlySet<Id>
  /** Minimum milliseconds between two request starts of one source. */
  readonly minIntervalMs: Readonly<Record<Id, number>>
  /** Maximum accepted response body size in bytes. */
  readonly maxResponseBytes: number
  /** Retries after HTTP 429 or 503 before failing. */
  readonly maxRetries: number
  /** First exponential backoff delay in milliseconds. */
  readonly baseBackoffMs: number
  /** Largest backoff or `Retry-After` wait in milliseconds. */
  readonly maxBackoffMs: number
  /** Timeout of each attempt and wait in milliseconds. */
  readonly requestTimeoutMs: number
}

/** Options of a {@link ReadOnlyHttpClient}. */
export interface ReadOnlyHttpClientOptions<Id extends string> {
  /** Spacing, size, retry, and timeout limits. */
  readonly limits: ReadOnlyHttpLimits<Id>
  /** Headers sent first on every request; request headers override them. */
  readonly headers: Readonly<Record<string, string>>
  /** Transport that sends each attempt. */
  readonly transport: ReadOnlyHttpTransport
  /** Clock of spacing and retrieval times. */
  readonly clock: Clock
  /** Wait used for spacing and backoff. */
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Builds the caller's error for each request failure. */
  readonly errors: ReadOnlyHttpErrors<Id>
}

/** One request of a {@link ReadOnlyHttpClient}. */
export interface ReadOnlyHttpClientRequest<Id extends string> {
  /** Source whose spacing and enablement apply. */
  readonly source: Id
  /** Read-only HTTP method. */
  readonly method: ReadOnlyHttpMethod
  /** Fully resolved target URL. */
  readonly url: string
  /** Optional request body. */
  readonly body?: string | undefined
  /** Extra headers. */
  readonly headers?: Readonly<Record<string, string>> | undefined
  /** Optional caller cancellation. */
  readonly signal?: AbortSignal | undefined
}

/** Per-source rate-limited read-only HTTP client with bounded retries and disposal. */
export class ReadOnlyHttpClient<Id extends string> {
  private readonly options: ReadOnlyHttpClientOptions<Id>
  private readonly queues = new Map<Id, Promise<void>>()
  private readonly lastRequestAt = new Map<Id, number>()
  private readonly controller = new AbortController()
  private disposed = false

  /**
   * @param options - limits, default headers, transport, clock, sleep, and error builders.
   */
  constructor(options: ReadOnlyHttpClientOptions<Id>) {
    this.options = options
  }

  /**
   * Abort all in-flight requests with the `disposing` error and reject later calls with the `disposed` error.
   * @returns resolution once queued spacing waits settle.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.controller.abort(this.options.errors.disposing())
    await Promise.allSettled([...this.queues.values()])
  }

  /**
   * Send one request after the source's spacing wait, retrying HTTP 429 and 503 with bounded backoff.
   * @param request - source, method, URL, optional body, headers, and cancellation.
   * @returns the 2xx response and its retrieval time in epoch milliseconds.
   * @throws the caller's error for disposal, a disabled source, an oversized response, HTTP 404, exhausted retries,
   * an over-long `Retry-After`, or another HTTP status; transport and sleep errors propagate unchanged.
   */
  async request(
    request: ReadOnlyHttpClientRequest<Id>,
  ): Promise<{ readonly response: ReadOnlyHttpResponse; readonly retrievedAt: number }> {
    const { limits, errors, clock } = this.options
    const source = request.source
    if (this.disposed) throw errors.disposed()
    if (!limits.enabledSet.has(source)) throw errors.disabled(source)
    const headers: Record<string, string> = { ...this.options.headers, ...request.headers }

    let attempt = 0
    while (true) {
      await this.waitTurn(source, request.signal)
      const response = await this.options.transport.send({
        method: request.method,
        url: request.url,
        headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        signal: this.combineSignal(request.signal),
        maxBytes: limits.maxResponseBytes,
      })
      if (response.body.byteLength > limits.maxResponseBytes) {
        throw errors.responseTooLarge(source, limits.maxResponseBytes)
      }
      if (response.status >= 200 && response.status < 300) {
        return { response, retrievedAt: clock.now().getTime() }
      }
      if (response.status === 404) throw errors.notFound(source)
      if (response.status === 429 || response.status === 503) {
        if (attempt >= limits.maxRetries) throw errors.rateLimited(source, attempt, response.status)
        const retryAfter = parseRetryAfterMs(response.headers['retry-after'], clock.now().getTime())
        const backoff = Math.min(limits.maxBackoffMs, limits.baseBackoffMs * (2 ** attempt))
        const delayMs = retryAfter !== undefined ? retryAfter : backoff
        if (delayMs > limits.maxBackoffMs) {
          throw errors.retryAfterTooLong(source, delayMs, limits.maxBackoffMs)
        }
        attempt += 1
        await this.options.sleep(delayMs, this.combineSignal(request.signal))
        continue
      }
      throw errors.http(source, response.status)
    }
  }

  private combineSignal(caller?: AbortSignal): AbortSignal {
    const signals: AbortSignal[] = [this.controller.signal, AbortSignal.timeout(this.options.limits.requestTimeoutMs)]
    if (caller !== undefined) signals.push(caller)
    return AbortSignal.any(signals)
  }

  private waitTurn(source: Id, signal?: AbortSignal): Promise<void> {
    const { clock, sleep } = this.options
    const previous = this.queues.get(source) ?? Promise.resolve()
    const spacing = this.options.limits.minIntervalMs[source]
    const turn = previous.catch(() => undefined).then(async () => {
      const last = this.lastRequestAt.get(source)
      if (last !== undefined && spacing > 0) {
        const remaining = spacing - (clock.now().getTime() - last)
        if (remaining > 0) await sleep(remaining, this.combineSignal(signal))
      }
      this.lastRequestAt.set(source, clock.now().getTime())
    })
    const tracked = turn.finally(() => {
      if (this.queues.get(source) === tracked) this.queues.delete(source)
    })
    this.queues.set(source, tracked)
    return turn
  }
}

/**
 * MCP `tools/call` result of a read-only connector tool: one text block, flagged on failure.
 * A type alias, so it is assignable to the SDK's open result object.
 */
export type ConnectorCallResult = {
  /** The JSON text of the value, or `CODE: message` of the failure. */
  content: [{ type: 'text'; text: string }]
  /** Present and true when the text describes a failure. */
  isError?: true
}

/**
 * Run one read-only connector MCP tool body and return its value as JSON text, or a coded failure of the caller's
 * error class as error text `CODE: message`; any other error propagates.
 * @param run - the tool body.
 * @param isCodedFailure - recognizes the caller's error class.
 * @returns the MCP tool result.
 */
export async function connectorCallResult(
  run: () => Promise<unknown>,
  isCodedFailure: (error: unknown) => error is Error & { readonly code: string },
): Promise<ConnectorCallResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await run()) }] }
  } catch (error: unknown) {
    if (!isCodedFailure(error)) throw error
    return { content: [{ type: 'text', text: `${error.code}: ${error.message}` }], isError: true }
  }
}
