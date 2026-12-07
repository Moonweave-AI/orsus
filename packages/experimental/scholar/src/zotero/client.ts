/**
 * Authenticated Zotero request execution: library paths, the API key header, request spacing, `Backoff` and
 * `Retry-After` handling, retries of 429 and 503, and status mapping.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/client
 */

import type { Clock } from '@moonweaveai/cantilune-util-time'
import { parseRetryAfter, SpacingGate } from '../fetcher.ts'
import type { ZoteroSpec } from './config.ts'
import { ZoteroError } from './errors.ts'
import type { ZoteroHttpResponse, ZoteroKeyReader, ZoteroTransport } from './types.ts'

/** What one call needs beyond the library prefix. */
export interface ZoteroCall {
  /** HTTP method. */
  readonly method: 'GET' | 'POST' | 'PATCH'
  /** Path below the library, such as `/items`. */
  readonly path: string
  /** Query parameters. */
  readonly query?: Readonly<Record<string, string | number>> | undefined
  /** Extra headers, such as `If-Modified-Since-Version` or `Zotero-Write-Token`. */
  readonly headers?: Readonly<Record<string, string>> | undefined
  /** JSON body of a write. */
  readonly body?: string | undefined
  /** Aborts waits and the request. */
  readonly signal?: AbortSignal | undefined
}

/** A successful Zotero answer. */
export interface ZoteroReply {
  /** `200`, `201`, `204`, or `304`. */
  readonly status: number
  /** `Last-Modified-Version` header, when present. */
  readonly version: number | undefined
  /** `Total-Results` header, when present. */
  readonly total: number | undefined
  /** Response body decoded as UTF-8; empty for `204` and `304`. */
  readonly text: string
}

const UTF8 = new TextDecoder('utf-8')
const USER_AGENT = 'cantilune-zotero/1'
const NON_NEGATIVE_INTEGER = /^\d+$/

function headerNumber(headers: ZoteroHttpResponse['headers'], name: string): number | undefined {
  const value = headers[name]
  return value !== undefined && NON_NEGATIVE_INTEGER.test(value) ? Number(value) : undefined
}

function statusError(status: number): ZoteroError {
  if (status === 401 || status === 403) return new ZoteroError(`Zotero refused the API key with status ${status}`, 'ZOTERO_FORBIDDEN', { status })
  if (status === 404) return new ZoteroError('Zotero has no such object', 'ZOTERO_NOT_FOUND', { status })
  if (status === 412) return new ZoteroError('the library changed after the version the request named', 'ZOTERO_CONFLICT', { status })
  return new ZoteroError(`Zotero answered with status ${status}`, 'ZOTERO_HTTP_ERROR', { status })
}

/** Executes requests to one library under the spacing, backoff, and retry rules. */
export class ZoteroClient {
  private readonly gate: SpacingGate
  /** Epoch milliseconds before which Zotero asked for no further request, from a `Backoff` header. */
  private backoffUntil = 0

  /**
   * @param spec - resolved settings.
   * @param transport - network port.
   * @param clock - timer source for spacing and backoff.
   * @param readKey - reads the current API key.
   */
  constructor(
    private readonly spec: ZoteroSpec,
    private readonly transport: ZoteroTransport,
    private readonly clock: Clock,
    private readonly readKey: ZoteroKeyReader,
  ) {
    this.gate = new SpacingGate(clock, spec.minIntervalMs, () => new ZoteroError('wait aborted by the caller', 'ZOTERO_ABORTED'))
  }

  /**
   * Send one call, retrying 429 and 503 answers within the retry budget.
   * @param call - method, path, query, headers, and body.
   * @returns the first answer with status 200, 201, 204, or 304.
   * @throws {@link ZoteroError} mapped from the status, with `ZOTERO_RATE_LIMITED` when the retry budget or `maxBackoffMs`
   *   is exhausted, plus the key reader's and the transport's failures.
   */
  async send(call: ZoteroCall): Promise<ZoteroReply> {
    this.refuseLongBackoff()
    const key = await this.readKey()
    const url = new URL(`${this.spec.origin}/${this.spec.libraryType}s/${this.spec.libraryId}${call.path}`)
    for (const [name, value] of Object.entries(call.query ?? {})) url.searchParams.set(name, String(value))
    for (let retry = 0; ; retry += 1) {
      await this.gate.acquire(call.signal)
      const response = await this.transport({
        method: call.method,
        url: url.href,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'application/json',
          'zotero-api-version': '3',
          'zotero-api-key': key,
          ...call.body === undefined ? {} : { 'content-type': 'application/json' },
          ...call.headers,
        },
        body: call.body,
        origin: this.spec.origin,
        maxBytes: this.spec.maxResponseBytes,
        timeoutMs: this.spec.requestTimeoutMs,
      }, call.signal)
      const now = this.clock.now().getTime()
      const backoff = headerNumber(response.headers, 'backoff')
      if (backoff !== undefined) {
        this.backoffUntil = Math.max(this.backoffUntil, now + backoff * 1000)
        this.gate.holdUntil(this.backoffUntil)
      }
      if (response.status !== 429 && response.status !== 503) return this.reply(response)
      const wait = parseRetryAfter(response.headers['retry-after'], now) ?? this.spec.baseBackoffMs * 2 ** retry
      if (retry >= this.spec.maxRetries || wait > this.spec.maxBackoffMs) {
        throw new ZoteroError('Zotero is rate limiting requests', 'ZOTERO_RATE_LIMITED', { status: response.status, retryAfterMs: wait })
      }
      this.gate.holdUntil(now + wait)
    }
  }

  private refuseLongBackoff(): void {
    const wait = this.backoffUntil - this.clock.now().getTime()
    if (wait > this.spec.maxBackoffMs) {
      throw new ZoteroError('Zotero asked clients to back off for longer than "maxBackoffMs"', 'ZOTERO_RATE_LIMITED', { retryAfterMs: wait })
    }
  }

  private reply(response: ZoteroHttpResponse): ZoteroReply {
    if (response.status === 304 || (response.status >= 200 && response.status < 300)) {
      return {
        status: response.status,
        version: headerNumber(response.headers, 'last-modified-version'),
        total: headerNumber(response.headers, 'total-results'),
        text: UTF8.decode(response.body),
      }
    }
    throw statusError(response.status)
  }
}
