/**
 * Registry transport: the injectable HTTP read behind the MCP registry source.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/transport
 */

import { CapabilityError } from './errors.ts'

/** One GET the registry source performs. */
export interface TransportRequest {
  /** Absolute https URL. */
  readonly url: string
  /** Aborted by the source timeout or catalog disposal. */
  readonly signal: AbortSignal
  /** Largest accepted body in bytes. */
  readonly maxBytes: number
}

/** A completed HTTP exchange. */
export interface TransportResponse {
  /** HTTP status code. */
  readonly status: number
  /** Response body decoded as UTF-8. */
  readonly body: string
}

/**
 * Performs one GET. Rejects when the exchange cannot complete; a non-2xx status is a response, not a rejection.
 * @param request - URL, abort signal, and body limit.
 * @returns the status and body.
 * @throws CapabilityError `CAPABILITY_SOURCE_INVALID` when the body exceeds `maxBytes`; any other rejection is a network failure.
 */
export type RegistryTransport = (request: TransportRequest) => Promise<TransportResponse>

/**
 * The production transport over the global `fetch`: no redirects, JSON accepted, body read up to `maxBytes`.
 * @param request - URL, abort signal, and body limit.
 * @returns the status and body.
 * @throws CapabilityError `CAPABILITY_SOURCE_INVALID` when the body exceeds `maxBytes`; fetch's own rejection otherwise.
 */
export const fetchTransport: RegistryTransport = async (request) => {
  const response = await fetch(request.url, { signal: request.signal, redirect: 'error', headers: { accept: 'application/json' } })
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  while (reader !== undefined) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > request.maxBytes) {
      await reader.cancel()
      throw new CapabilityError('The registry response exceeds the configured size limit.', 'CAPABILITY_SOURCE_INVALID')
    }
    chunks.push(value)
  }
  return { status: response.status, body: Buffer.concat(chunks).toString('utf8') }
}
