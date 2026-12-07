/**
 * Polite request execution: per-source spacing, `Retry-After`-aware backoff on 429 and 503, and status mapping.
 * @module @moonweaveai/cantilune-experimental-scholar/fetcher
 */

import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { ScholarSpec } from './config.ts'
import { ScholarError } from './errors.ts'
import { SCHOLAR_SOURCES, type ScholarSource } from './ids.ts'
import { USER_AGENT_PRODUCT } from './sources/common.ts'
import type { ScholarHttpResponse, ScholarTransport } from './types.ts'

/** What one GET needs beyond the URL. */
export interface PoliteRequest {
  /** Source the request counts against. */
  readonly source: ScholarSource
  /** Absolute `https:` URL. */
  readonly url: string
  /** Hosts the request and redirects may reach. */
  readonly hosts: readonly string[]
  /** Body size limit in bytes. */
  readonly maxBytes: number
  /** Aborts waits and the request. */
  readonly signal?: AbortSignal | undefined
}

/**
 * Wait on the injected clock.
 * @param clock - timer source.
 * @param ms - milliseconds to wait.
 * @param aborted - builds the failure that rejects the wait when the signal fires.
 * @param signal - aborts the wait.
 * @returns resolution after the delay.
 */
export function sleep(clock: Clock, ms: number, aborted: () => Error, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(aborted())
      return
    }
    const onAbort = (): void => {
      clock.clearTimeout(handle)
      reject(aborted())
    }
    const handle = clock.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Spacing gate of one remote service: callers pass in arrival order and never closer together than `minIntervalMs`. */
export class SpacingGate {
  private nextAt = 0
  private tail: Promise<void> = Promise.resolve()

  /**
   * @param clock - timer source.
   * @param minIntervalMs - least spacing between two reservations.
   * @param aborted - builds the failure that rejects a waiter whose signal fires.
   */
  constructor(private readonly clock: Clock, private readonly minIntervalMs: number, private readonly aborted: () => Error) {}

  /**
   * Wait until the source may be called again, then reserve the next slot.
   * @param signal - aborts the wait; an aborted waiter releases its place in line.
   * @returns resolution when the caller may send.
   */
  acquire(signal: AbortSignal | undefined): Promise<void> {
    const previous = this.tail
    const turn = (async () => {
      await this.untilEarlierWaiters(previous, signal)
      // A hold set while this caller waited moves the slot, so the wait is measured again after each sleep.
      for (let wait = this.nextAt - this.clock.now().getTime(); wait > 0; wait = this.nextAt - this.clock.now().getTime()) {
        await sleep(this.clock, wait, this.aborted, signal)
      }
      this.nextAt = this.clock.now().getTime() + this.minIntervalMs
    })()
    // Later callers wait for the earlier ones even when this caller leaves the line early.
    this.tail = previous.then(() => turn).catch(() => undefined)
    return turn
  }

  /**
   * Wait for the callers ahead, rejecting at once when the signal fires.
   * @param previous - settles when every earlier caller has its slot or left the line.
   * @param signal - aborts the wait.
   * @returns resolution once the earlier callers are done.
   */
  private untilEarlierWaiters(previous: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
    if (signal === undefined) return previous
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(this.aborted())
        return
      }
      const onAbort = (): void => { reject(this.aborted()) }
      signal.addEventListener('abort', onAbort, { once: true })
      void previous.then(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
  }

  /**
   * Hold every later caller until an instant, never earlier than the current reservation.
   * @param epochMs - instant before which the source must not be called.
   */
  holdUntil(epochMs: number): void {
    this.nextAt = Math.max(this.nextAt, epochMs)
  }
}

/**
 * Read a `Retry-After` header as milliseconds.
 * @param value - header value: delay seconds or an HTTP date.
 * @param nowMs - current epoch milliseconds.
 * @returns the wait, or `undefined` when the header is absent or unusable.
 */
export function parseRetryAfter(value: string | undefined, nowMs: number): number | undefined {
  if (value === undefined) return undefined
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const date = Date.parse(value)
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowMs)
}

/** Executes requests for all sources under their spacing and backoff rules. */
export class PoliteFetcher {
  private readonly gates = new Map<ScholarSource, SpacingGate>()
  private readonly userAgent: string

  /**
   * @param spec - resolved settings.
   * @param transport - network port.
   * @param clock - timer source for spacing and backoff.
   */
  constructor(
    private readonly spec: ScholarSpec,
    private readonly transport: ScholarTransport,
    private readonly clock: Clock,
  ) {
    this.userAgent = `${USER_AGENT_PRODUCT} (mailto:${spec.contact})`
    for (const source of SCHOLAR_SOURCES) {
      this.gates.set(source, new SpacingGate(clock, spec.minIntervalMs[source], () => new ScholarError('wait aborted by the caller', 'SCHOLAR_ABORTED', { source })))
    }
  }

  /**
   * GET a URL, retrying 429 and 503 answers within the retry budget.
   * @param request - source, URL, host list, size limit, and abort signal.
   * @returns the first response that is not 429 or 503.
   * @throws {@link ScholarError} with `SCHOLAR_RATE_LIMITED` when the budget or `maxBackoffMs` is exhausted, plus the transport's failures.
   */
  async send(request: PoliteRequest): Promise<ScholarHttpResponse> {
    const gate = this.gates.get(request.source)
    /* v8 ignore next 2 -- the constructor creates a gate for every source. */
    if (gate === undefined) throw new ScholarError('source has no rate limiter', 'SCHOLAR_INPUT_INVALID', { source: request.source })
    for (let retry = 0; ; retry += 1) {
      await gate.acquire(request.signal)
      const response = await this.transport({
        url: request.url,
        headers: { 'user-agent': this.userAgent, accept: '*/*' },
        allowedHosts: request.hosts,
        maxBytes: request.maxBytes,
        timeoutMs: this.spec.requestTimeoutMs,
        maxRedirects: this.spec.maxRedirects,
        source: request.source,
      }, request.signal)
      if (response.status !== 429 && response.status !== 503) return response
      const now = this.clock.now().getTime()
      const wait = parseRetryAfter(response.headers['retry-after'], now) ?? this.spec.baseBackoffMs * 2 ** retry
      if (retry >= this.spec.maxRetries || wait > this.spec.maxBackoffMs) {
        throw new ScholarError(`${request.source} is rate limiting requests`, 'SCHOLAR_RATE_LIMITED', { source: request.source, status: response.status, retryAfterMs: wait })
      }
      gate.holdUntil(now + wait)
    }
  }
}
