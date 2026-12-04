/**
 * HTTP to the ComfyUI server over relay streams of an environment. Nothing listens on the Host and no Host network
 * path is used: each request runs over its own relay process that connects to the server inside the environment.
 * @module @moonweaveai/dsh-experimental-media-comfyui/transport
 */

import { request as httpRequest } from 'node:http'
import type { Duplex } from 'node:stream'

/** One HTTP request to the server. */
export interface ComfyRequest {
  readonly method: 'GET' | 'POST'
  /** Path and query, such as `/history/abc`. */
  readonly path: string
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: Uint8Array | undefined
}

/** One HTTP response with its whole body. */
export interface ComfyResponse {
  readonly status: number
  readonly body: Uint8Array
}

/**
 * Send one request to the ComfyUI server.
 * @param request - method, path, headers and body.
 * @param signal - cancels the request.
 * @returns the response; any status, including errors, is a response.
 * @throws Error when the server cannot be reached, the request times out, the response is too large, or `signal` aborts.
 */
export type ComfyTransport = (request: ComfyRequest, signal: AbortSignal) => Promise<ComfyResponse>

/** Inputs of {@link tunnelTransport}. */
export interface TunnelTransportOptions {
  /**
   * Open one stream to the server inside the environment.
   * @param signal - ends the stream when it aborts.
   * @returns a duplex stream carrying one TCP connection.
   */
  readonly connect: (signal: AbortSignal) => Duplex
  /** Server host as the `Host` header names it. */
  readonly host: string
  /** Server port. */
  readonly port: number
  /** Milliseconds one request may take. */
  readonly requestTimeoutMs: number
  /** Largest response body accepted, in bytes. */
  readonly maxResponseBytes: number
}

/**
 * Build a transport that sends each request over a fresh stream.
 * @param options - stream opener, server address, timeout, and response limit.
 * @returns the transport.
 */
export function tunnelTransport(options: TunnelTransportOptions): ComfyTransport {
  const { connect, host, port, requestTimeoutMs, maxResponseBytes } = options
  return (request, signal) => new Promise<ComfyResponse>((resolve, reject) => {
    const guard = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
    let socket: Duplex
    try {
      socket = connect(guard)
    } catch (error) {
      reject(new Error('could not open a stream to the server', { cause: error }))
      return
    }
    const body = request.body
    const headers: Record<string, string> = { ...request.headers, host: `${host}:${port}`, connection: 'close' }
    if (body !== undefined) headers['content-length'] = String(body.byteLength)
    const outgoing = httpRequest({ createConnection: () => socket, method: request.method, path: request.path, headers }, (incoming) => {
      const chunks: Buffer[] = []
      let size = 0
      incoming.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxResponseBytes) {
          const error = new Error(`response is larger than ${maxResponseBytes} bytes`)
          reject(error)
          outgoing.destroy(error)
        } else {
          chunks.push(chunk)
        }
      })
      incoming.on('end', () => { resolve({ status: incoming.statusCode as number, body: Buffer.concat(chunks) }) })
      incoming.on('error', reject)
    })
    const abort = (): void => { outgoing.destroy(guard.reason as Error) }
    guard.addEventListener('abort', abort, { once: true })
    if (guard.aborted) abort()
    outgoing.once('close', () => {
      guard.removeEventListener('abort', abort)
      socket.destroy()
    })
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}
