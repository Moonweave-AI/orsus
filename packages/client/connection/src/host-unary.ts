/** Loopback client for a separately started Host's authenticated standalone unary endpoints. */

import { API_PATH } from './api-path.ts'
import { createWebConnectionRpc } from './client/rpc.ts'
import { isLoopbackHostname } from './loopback-hostname.ts'
import type { ConnectionRpcResult } from './rpc.ts'

/** Transport configuration for one standalone Host client. */
export interface HostUnaryClientOptions {
  /** Root URL of the local Host, without credentials, a mount path, or a query. */
  readonly url: string
  /** Authorization metadata for the dedicated Host service. */
  readonly authorization: string
  /** Deadline in milliseconds for each request. */
  readonly timeoutMs: number
  /** Cancels every call made under this credential. */
  readonly signal?: AbortSignal
}

/** Unary RPC transport with no subprocess, session, or WebSocket ownership. */
export interface HostUnaryClient {
  /**
   * Call one exact shared Host endpoint.
   * @param endpoint - Gateway endpoint, relative to the shared API channel.
   * @param args - named arguments from the endpoint's Remote signature.
   * @returns the Gateway's result envelope.
   */
  call(endpoint: string, args: Readonly<Record<string, unknown>>): Promise<ConnectionRpcResult<unknown>>
}

/**
 * Create a caller restricted to the local Host. Requests cannot follow redirects.
 * @param options - Host origin, request authorization, and cancellation controls.
 * @returns the caller for the configured Host.
 */
export function createHostUnaryClient(options: HostUnaryClientOptions): HostUnaryClient {
  const origin = new URL(options.url)
  if (!isLoopbackHostname(origin.hostname) || (origin.protocol !== 'http:' && origin.protocol !== 'https:')
    || origin.username !== '' || origin.password !== '' || origin.pathname !== '/'
    || origin.search !== '' || origin.hash !== '') {
    throw new TypeError('Host unary SDK requires a loopback HTTP(S) origin')
  }
  const headers = new Headers({ authorization: options.authorization })
  const rpc = createWebConnectionRpc(
    (route, init) => fetch(new URL(route, origin), init),
    undefined,
    () => {
      const timeout = AbortSignal.timeout(options.timeoutMs)
      return { headers, signal: options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]) }
    },
  )
  return {
    call(endpoint, args) {
      return rpc.call(API_PATH, endpoint, { args })
    },
  }
}
