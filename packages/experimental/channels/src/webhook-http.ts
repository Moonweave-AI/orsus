/**
 * HTTP intake helpers of the webhook adapters: a bounded body reader, a constant-time secret comparison, and
 * plain-text responses.
 * @module @moonweaveai/orsus-experimental-channels/webhook-http
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { ChannelError } from './errors.ts'
import type { ChannelLogger, InboundChannelMessage } from './types.ts'

/** HTTP refusal whose message is safe to return to the sender. */
export class HttpRefusal extends Error {
  override readonly name = 'HttpRefusal'

  /**
   * @param status - HTTP status to answer with.
   * @param message - text that carries no request data.
   */
  constructor(readonly status: 400 | 401 | 405 | 413 | 415 | 503, message: string) {
    super(message)
  }
}

/**
 * Read a request body as UTF-8 text, refusing more than a byte limit.
 * @param request - incoming request whose body nothing has consumed.
 * @param maxBodyBytes - positive limit.
 * @returns the body once the request ends.
 * @throws HttpRefusal with 413 beyond the limit, or 400 for a broken stream or invalid UTF-8.
 */
export async function readBoundedBody(request: IncomingMessage, maxBodyBytes: number): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  try {
    // The request sets no encoding, so every chunk is a Buffer.
    for await (const bytes of request as AsyncIterable<Buffer>) {
      size += bytes.byteLength
      if (size > maxBodyBytes) {
        request.resume()
        throw new HttpRefusal(413, 'request body is too large')
      }
      chunks.push(bytes)
    }
  } catch (error: unknown) {
    if (error instanceof HttpRefusal) throw error
    throw new HttpRefusal(400, 'request body was aborted')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
  } catch {
    // The decoder is the only statement in the try; a fatal decoder throws only on invalid UTF-8.
    throw new HttpRefusal(400, 'request body is not valid UTF-8')
  }
}

/**
 * Compare two secrets without leaking their length or the first differing byte through timing.
 * @param expected - the stored secret.
 * @param presented - the value the sender supplied.
 * @returns whether both are the same text.
 */
export function secretsEqual(expected: string, presented: string): boolean {
  return timingSafeEqual(createHash('sha256').update(expected).digest(), createHash('sha256').update(presented).digest())
}

/**
 * Answer a request once.
 * @param response - the response to finish.
 * @param status - HTTP status.
 * @param message - plain-text body; omitted for an empty body.
 */
export function respond(response: ServerResponse, status: number, message?: string): void {
  if (message === undefined) {
    response.writeHead(status)
    response.end()
    return
  }
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  response.end(message)
}

/**
 * Answer a request once with a JSON body.
 * @param response - the response to finish.
 * @param status - HTTP status.
 * @param value - JSON-serializable body.
 */
export function respondJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

/**
 * Parse JSON text.
 * @param text - candidate JSON.
 * @returns the parsed value, or `undefined` when the text is not JSON.
 */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    // JSON.parse is the only statement in the try; a non-JSON body is the answer "not accepted".
    return undefined
  }
}

const XML_DTD_OR_ENTITY_PATTERN = /<!\s*(?:DOCTYPE|ENTITY)\b/i

/**
 * Reject XML payloads containing DTD or entity declarations (XXE defense) outside well-formed CDATA sections.
 * @param xml - raw or decrypted XML body.
 * @throws HttpRefusal with `400` when a `<!DOCTYPE` or `<!ENTITY` declaration is present.
 */
export function assertSafeFlatXml(xml: string): void {
  const outsideCdata = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
  if (XML_DTD_OR_ENTITY_PATTERN.test(outsideCdata)) {
    throw new HttpRefusal(400, 'XML DTD and entity declarations are not allowed')
  }
}

/**
 * Read one flat XML element after rejecting DTD and entity declarations. Never expands entities or follows DTDs, and
 * reads only the first element matching `tag`.
 * @param xml - raw or decrypted XML body.
 * @param tag - literal XML element name.
 * @returns inner CDATA or text content, or `undefined` when absent.
 * @throws HttpRefusal with `400` when a `<!DOCTYPE` or `<!ENTITY` declaration is present.
 */
export function safeFlatXmlField(xml: string, tag: string): string | undefined {
  assertSafeFlatXml(xml)
  const match = new RegExp(`<${tag}>((?:<!\\[CDATA\\[[\\s\\S]*?\\]\\]>)+|[^<]*)</${tag}>`).exec(xml)
  if (match === null) return undefined
  const inner = match[1]
  if (inner === undefined) return undefined
  if (!inner.startsWith('<![CDATA[')) return inner
  return inner.replaceAll(']]><![CDATA[', '').slice('<![CDATA['.length, -']]>'.length)
}

/**
 * Check a platform timestamp against the replay window.
 * @param timestampSeconds - Unix seconds the platform signed.
 * @param nowMs - current time in epoch milliseconds.
 * @param windowSeconds - largest accepted difference in either direction.
 * @returns whether the timestamp is a finite number inside the window.
 */
export function withinReplayWindow(timestampSeconds: number, nowMs: number, windowSeconds: number): boolean {
  return Number.isFinite(timestampSeconds) && Math.abs(nowMs / 1000 - timestampSeconds) <= windowSeconds
}

/**
 * Parse a header or query value that must be a plain decimal integer.
 * @param value - candidate text.
 * @returns the integer, or `undefined` when the text is not one.
 */
export function parseDecimal(value: string | undefined): number | undefined {
  return value !== undefined && /^[0-9]{1,15}$/.test(value) ? Number(value) : undefined
}

/**
 * Run the intake of one webhook request and turn every failure into a response. A refusal answers with its own
 * status; an admission refusal is acknowledged so the platform does not redeliver; anything else is retryable.
 * @param label - adapter name used in log lines.
 * @param logger - receives contained failures; entries carry no request data.
 * @param response - the response to finish.
 * @param run - verifies and admits the request, and answers it on success.
 * @returns resolution once the response is finished.
 */
export async function guardWebhook(
  label: string,
  logger: ChannelLogger,
  response: ServerResponse,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run()
  } catch (error: unknown) {
    if (error instanceof HttpRefusal) {
      respond(response, error.status, error.message)
    } else if (error instanceof ChannelError && (error.code === 'CHANNEL_MESSAGE_REJECTED' || error.code === 'CHANNEL_MESSAGE_INVALID')) {
      logger.warn(`channels: ${label} message was not admitted (${error.code})`)
      respond(response, 200)
    } else {
      logger.warn(`channels: ${label} webhook failed (${error instanceof ChannelError ? error.code : 'unexpected error'})`)
      respond(response, 503, 'webhook ingress is unavailable')
    }
  }
}

/**
 * Require one HTTP method.
 * @param request - incoming request.
 * @param response - the response; its `allow` header is set on refusal.
 * @param method - the accepted method.
 * @throws HttpRefusal with 405 for any other method.
 */
export function requireMethod(request: IncomingMessage, response: ServerResponse, method: 'GET' | 'POST'): void {
  if (request.method !== method) {
    response.setHeader('allow', method)
    throw new HttpRefusal(405, 'method not allowed')
  }
}

/**
 * Read a header that must appear exactly once.
 * @param request - incoming request.
 * @param name - lowercase header name.
 * @returns the value, or `undefined` when the header is absent or repeated.
 */
export function singleHeader(request: IncomingMessage, name: string): string | undefined {
  const values = request.headersDistinct[name]
  return values?.length === 1 ? values[0] : undefined
}

/** Persistent or bounded in-memory deduplication store keyed by webhook `messageId`. */
export interface WebhookDedupStore {
  /**
   * Check whether a `messageId` is already recorded and unexpired.
   * @param messageId - platform event message id.
   * @param nowMs - current Unix epoch milliseconds.
   * @returns `true` when the message should be suppressed as a duplicate.
   */
  has(messageId: string, nowMs: number): boolean
  /**
   * Record a `messageId` until `expiresAtMs`.
   * @param messageId - platform event message id.
   * @param expiresAtMs - expiration timestamp in Unix epoch milliseconds.
   */
  add(messageId: string, expiresAtMs: number): void
  /**
   * Forget a `messageId` after a transient admission failure so platform retries can succeed.
   * @param messageId - platform event message id.
   */
  delete(messageId: string): void
}

/**
 * Create a bounded in-memory TTL deduplication store driven strictly by `clock`.
 * @param maxEntries - maximum retained message ids before pruning expired and oldest entries.
 * @param clock - clock supplying current epoch milliseconds for expiry pruning.
 * @returns bounded {@link WebhookDedupStore}.
 */
export function createMemoryDedupStore(maxEntries: number, clock: Clock): WebhookDedupStore {
  const limit = Math.max(1, maxEntries)
  const seen = new Map<string, number>()
  const prune = (nowMs: number): void => {
    for (const [id, expiresAt] of seen) {
      if (expiresAt <= nowMs) seen.delete(id)
    }
    while (seen.size >= limit) {
      const oldest = seen.keys().next().value
      if (oldest === undefined) break
      seen.delete(oldest)
    }
  }
  return {
    has(messageId: string, nowMs: number): boolean {
      const expiresAt = seen.get(messageId)
      if (expiresAt === undefined) return false
      if (expiresAt <= nowMs) {
        seen.delete(messageId)
        return false
      }
      return true
    },
    add(messageId: string, expiresAtMs: number): void {
      if (!seen.has(messageId) && seen.size >= limit) prune(clock.now().getTime())
      seen.delete(messageId)
      seen.set(messageId, expiresAtMs)
    },
    delete(messageId: string): void {
      seen.delete(messageId)
    },
  }
}

/**
 * Sleep for `delayMs` on `clock`, rejecting immediately if `signal` aborts.
 * @param clock - clock owning the timer.
 * @param delayMs - non-negative backoff duration in milliseconds.
 * @param signal - cancellation signal.
 * @param failureMessage - secret-free error text raised on abort.
 * @returns resolution once the timer fires.
 * @throws ChannelError `CHANNEL_SEND_FAILED` when aborted before the timer fires.
 */
export function waitWithClock(clock: Clock, delayMs: number, signal: AbortSignal, failureMessage: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ChannelError(failureMessage, 'CHANNEL_SEND_FAILED'))
      return
    }
    const onAbort = (): void => {
      clock.clearTimeout(timer)
      reject(new ChannelError(failureMessage, 'CHANNEL_SEND_FAILED'))
    }
    const timer = clock.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Configuration of {@link createAsyncWebhookQueue}. */
export interface AsyncWebhookQueueOptions {
  /** Adapter label used in secret-free diagnostic warnings. */
  readonly label: string
  /** Deduplication store keyed by `messageId`. */
  readonly dedup: WebhookDedupStore
  /** Deduplication retention duration in milliseconds. */
  readonly dedupTtlMs: number
  /** Maximum queued and in-flight admissions before rejecting with backpressure. */
  readonly maxPending: number
  /** Logger receiving secret-free warnings. */
  readonly logger: ChannelLogger
  /** Downstream message admission handler. */
  readonly ingest: (adapter: string, message: InboundChannelMessage) => Promise<unknown>
  /** Optional unbind/revocation check re-evaluated immediately before running `ingest`. */
  readonly isActive?: (() => boolean) | undefined
  /** Optional observer invoked after admission settles without risking dedup rollback. */
  readonly onAsyncSettled?: ((result: { readonly messageId: string; readonly status: 'admitted' | 'rejected' | 'error' }) => void) | undefined
}

/**
 * Create a bounded sequential async admission queue for fast-ACK webhooks (QQ, WeCom).
 * Retains dedup only for permanent input rejections (`CHANNEL_MESSAGE_REJECTED` | `CHANNEL_MESSAGE_INVALID`);
 * retryable `ChannelError` codes, unbind skips, and unexpected failures free the dedup key for recovery.
 * @param options - queue bounds, dedup store, logger, admission handler, and lifecycle hooks.
 * @returns enqueue function returning `false` when backpressured (`503`).
 */
export function createAsyncWebhookQueue(options: AsyncWebhookQueueOptions): {
  enqueue(message: InboundChannelMessage, nowMs: number): boolean
} {
  let pendingCount = 0
  let queue: Promise<void> = Promise.resolve()
  const safeWarn = (message: string): void => {
    try {
      options.logger.warn(message)
    } catch (_loggerError) {
      // Logger failures must never stall the async admission queue or leak pending slots.
    }
  }
  const safeDeleteDedup = (messageId: string): void => {
    try {
      options.dedup.delete(messageId)
    } catch (_dedupError) {
      safeWarn(`channels: ${options.label} dedup release failed (unexpected error)`)
    }
  }
  const notifySettled = (messageId: string, status: 'admitted' | 'rejected' | 'error'): void => {
    if (options.onAsyncSettled === undefined) return
    try {
      options.onAsyncSettled({ messageId, status })
    } catch (_callbackError) {
      safeWarn(`channels: ${options.label} async settlement callback failed (unexpected error)`)
    }
  }
  return {
    enqueue(message: InboundChannelMessage, nowMs: number): boolean {
      if (options.dedup.has(message.messageId, nowMs)) return true
      if (pendingCount >= options.maxPending) return false
      options.dedup.add(message.messageId, nowMs + options.dedupTtlMs)
      pendingCount += 1
      const run = async (): Promise<void> => {
        let status: 'admitted' | 'rejected' | 'error' = 'error'
        try {
          if (options.isActive?.() === false) {
            safeDeleteDedup(message.messageId)
            safeWarn(`channels: ${options.label} webhook skipped (adapter unbound)`)
            status = 'rejected'
          } else {
            await options.ingest(options.label, message)
            status = 'admitted'
          }
        } catch (error) {
          if (
            error instanceof ChannelError
            && (error.code === 'CHANNEL_MESSAGE_REJECTED' || error.code === 'CHANNEL_MESSAGE_INVALID')
          ) {
            status = 'rejected'
            safeWarn(`channels: ${options.label} message was not admitted (${error.code})`)
          } else {
            // Transient errors (including retryable ChannelError codes) free dedup so retries can recover.
            status = 'error'
            safeDeleteDedup(message.messageId)
            safeWarn(`channels: ${options.label} webhook failed (${error instanceof ChannelError ? error.code : 'unexpected error'})`)
          }
        } finally {
          pendingCount -= 1
        }
        notifySettled(message.messageId, status)
      }
      queue = queue.then(run, run)
      return true
    },
  }
}

/**
 * Require a signature header and a timestamp inside the replay window, before the body is read.
 * @param request - incoming request.
 * @param headers - lowercase names of the timestamp header (Unix seconds) and the signature header.
 * @param nowMs - current time in epoch milliseconds.
 * @param windowSeconds - largest accepted difference in either direction.
 * @returns the timestamp text, which is part of the signed message.
 * @throws HttpRefusal with 401 when a header is missing, repeated, or malformed, or the timestamp is outside the window.
 */
export function requireFreshSignature(
  request: IncomingMessage,
  headers: { readonly timestamp: string; readonly signature: string },
  nowMs: number,
  windowSeconds: number,
): string {
  const timestamp = singleHeader(request, headers.timestamp)
  const seconds = parseDecimal(timestamp)
  if (timestamp === undefined || seconds === undefined || singleHeader(request, headers.signature) === undefined) {
    throw new HttpRefusal(401, 'invalid signature')
  }
  if (!withinReplayWindow(seconds, nowMs, windowSeconds)) throw new HttpRefusal(401, 'timestamp is outside the replay window')
  return timestamp
}
