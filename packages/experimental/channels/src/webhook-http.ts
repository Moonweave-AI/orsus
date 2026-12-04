/**
 * HTTP intake helpers of the webhook adapters: a bounded body reader, a constant-time secret comparison, and
 * plain-text responses.
 * @module @moonweaveai/dsh-experimental-channels/webhook-http
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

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
