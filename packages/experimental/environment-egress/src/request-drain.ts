/**
 * Bounded read of the request body that follows a refused HTTP request.
 * @module @moonweaveai/cantilune-experimental-environment-egress/request-drain
 */

import type { IncomingMessage } from 'node:http'

/** Limits of one drain: whichever is reached first ends it. */
export interface RequestDrainLimits {
  /** Largest number of body bytes read before the drain gives up. */
  readonly maxBytes: number
  /** Longest time in milliseconds the drain waits for the rest of the body. */
  readonly timeoutMs: number
}

/**
 * Read and discard the rest of a request body so the connection can close without unread bytes. A server that
 * closes a socket holding unread request bytes makes the kernel reset the connection, and the client then loses the
 * refusal that was already sent.
 * @param req - request whose body is unread; its handler must not have consumed any of it.
 * @param limits - byte and time bounds on the drain.
 * @returns `true` when the whole body was read, `false` when the byte or time bound was reached or the client left;
 * the caller then closes the connection. Never rejects.
 */
export async function drainRequestBody(req: IncomingMessage, limits: RequestDrainLimits): Promise<boolean> {
  if (req.complete) return true
  return await new Promise<boolean>((resolve) => {
    let received = 0
    const settle = (complete: boolean): void => {
      clearTimeout(timer)
      req.removeListener('data', onData)
      req.removeListener('end', onEnd)
      req.removeListener('close', onClose)
      req.removeListener('error', onClose)
      resolve(complete)
    }
    const timer = setTimeout(() => { settle(false) }, limits.timeoutMs)
    const onData = (chunk: Buffer): void => {
      received += chunk.length
      if (received > limits.maxBytes) settle(false)
    }
    const onEnd = (): void => { settle(true) }
    const onClose = (): void => { settle(req.complete) }
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('close', onClose)
    req.once('error', onClose)
  })
}
