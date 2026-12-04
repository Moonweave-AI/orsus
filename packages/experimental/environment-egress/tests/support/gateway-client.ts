/** HTTP client for the credential gateway's Unix socket, with streaming access to the request and the response. */

import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http'

/** A complete gateway reply. */
export interface GatewayReply {
  readonly statusCode: number
  readonly headers: IncomingHttpHeaders
  readonly body: string
}

/** Options of one gateway request. */
export interface GatewaySendOptions {
  readonly method?: string
  readonly headers?: Record<string, string>
  readonly body?: string
}

/**
 * Send one request to the gateway socket and collect the whole reply.
 * @param socketPath - gateway Unix socket.
 * @param path - request path below the gateway root.
 * @param options - method, headers, and body.
 * @returns the reply; rejects when the connection closes before the reply completes.
 */
export async function sendGateway(socketPath: string, path: string, options: GatewaySendOptions = {}): Promise<GatewayReply> {
  return await new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : Buffer.from(options.body)
    const headers = { ...(body === undefined ? {} : { 'content-length': String(body.length) }), ...options.headers }
    const req = httpRequest({ socketPath, path, method: options.method ?? 'GET', headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
      })
      res.on('aborted', () => { reject(new Error('response aborted')) })
    })
    req.on('error', reject)
    req.end(body)
  })
}

/** A request left open so a test can change state while the gateway is still serving it. */
export interface OpenGatewayRequest {
  readonly req: ClientRequest
  /** Resolves with the response head once it arrives; never rejects. */
  readonly response: Promise<IncomingMessage | undefined>
  /** Resolves when the connection has closed, with whether the response (if any) ended normally. */
  readonly settled: Promise<{ readonly completed: boolean; readonly status: number | undefined }>
}

/**
 * Open a request without ending it.
 * @param socketPath - gateway Unix socket.
 * @param path - request path below the gateway root.
 * @param method - HTTP method.
 * @param headers - request headers; set `transfer-encoding: chunked` or a `content-length` to frame the body.
 * @returns the live request and promises for its response and its end.
 */
export function openGatewayRequest(
  socketPath: string,
  path: string,
  method: string,
  headers: Record<string, string>,
): OpenGatewayRequest {
  let onResponse!: (res: IncomingMessage | undefined) => void
  const response = new Promise<IncomingMessage | undefined>((resolve) => { onResponse = resolve })
  let completed = false
  let status: number | undefined
  const req = httpRequest({ socketPath, path, method, headers }, (res) => {
    status = res.statusCode
    onResponse(res)
    res.resume()
    res.once('end', () => { completed = true })
  })
  const settled = new Promise<{ readonly completed: boolean; readonly status: number | undefined }>((resolve) => {
    req.once('error', () => { onResponse(undefined) })
    req.once('close', () => {
      onResponse(undefined)
      resolve({ completed, status })
    })
  })
  return { req, response, settled }
}
