/**
 * Replays recorded ComfyUI HTTP exchanges through the transport interface: no network and no GPU.
 * @module
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ComfyRequest, ComfyResponse, ComfyTransport } from '../../src/transport.ts'

/** One recorded exchange. A `json` response is serialized; a `base64` response is decoded. */
export interface Exchange {
  readonly request: { readonly method: 'GET' | 'POST'; readonly path: string }
  readonly response: { readonly status: number; readonly json?: unknown; readonly base64?: string }
}

/** A replay transport plus what it saw. */
export interface Replay {
  readonly transport: ComfyTransport
  /** Requests received, in order. */
  readonly requests: ComfyRequest[]
  /** Exchanges not yet consumed. */
  remaining(): number
}

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url))

/**
 * Read a recorded scenario.
 * @param name - fixture file name.
 * @returns its exchanges in recorded order.
 */
export function recorded(name: string): readonly Exchange[] {
  return (JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as { exchanges: Exchange[] }).exchanges
}

/**
 * Build a transport that answers requests with the exchanges in order and fails on any mismatch.
 * @param exchanges - recorded exchanges.
 * @returns the transport and its request log.
 */
export function replay(exchanges: readonly Exchange[]): Replay {
  let next = 0
  const requests: ComfyRequest[] = []
  const transport: ComfyTransport = (request) => {
    requests.push(request)
    const exchange = exchanges[next]
    if (exchange === undefined) return Promise.reject(new Error(`unexpected request ${request.method} ${request.path}`))
    next += 1
    if (exchange.request.method !== request.method || exchange.request.path !== request.path) {
      return Promise.reject(new Error(`expected ${exchange.request.method} ${exchange.request.path}, got ${request.method} ${request.path}`))
    }
    const { status, json, base64 } = exchange.response
    const body = base64 === undefined ? Buffer.from(JSON.stringify(json)) : Buffer.from(base64, 'base64')
    const response: ComfyResponse = { status, body }
    return Promise.resolve(response)
  }
  return { transport, requests, remaining: () => exchanges.length - next }
}

/**
 * Parse the JSON body of a recorded request.
 * @param request - a request whose body is JSON; undefined or bodiless fails the test.
 * @returns the parsed value.
 */
export function bodyJson(request: ComfyRequest | undefined): Record<string, unknown> {
  if (request?.body === undefined) throw new Error('the request has no body')
  return JSON.parse(Buffer.from(request.body).toString('utf8')) as Record<string, unknown>
}
