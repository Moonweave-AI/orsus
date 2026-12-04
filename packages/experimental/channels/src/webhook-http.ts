/**
 * HTTP intake helpers of the webhook adapters: a bounded body reader, a constant-time secret comparison, and
 * plain-text responses.
 * @module @moonweaveai/dsh-experimental-channels/webhook-http
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ChannelError } from './errors.ts'
import type { ChannelLogger } from './types.ts'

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
