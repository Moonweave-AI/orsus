/**
 * Recovery from connections that break before an answer arrives. A local proxy or VPN app closes idle tunnels, changes
 * its server or restarts at any time, and the request that meets the closed tunnel fails although the next one works.
 * @module @moonweaveai/orsus-http-proxy/recovery
 */

import type { Dispatcher } from 'undici'

/** Methods whose request may be sent again after it reached the server. */
const REPEATABLE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Failures raised before a connection to the server existed, so that no part of the request was sent. */
const UNSENT_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT',
])

/** Failures of a connection that existed. */
const BROKEN_CODES: ReadonlySet<string> = new Set(['UND_ERR_SOCKET', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT'])

/** The message undici gives a proxy that answered `CONNECT` with a refusal; it has no code of its own. */
const TUNNEL_REFUSED = /^Proxy response \(5\d\d\)/u

/** Waits before the second and the third attempt, in milliseconds. */
const DEFAULT_DELAYS_MS: readonly number[] = [100, 600]

/** Hooks and bounds of {@link recoverConnections}. */
export interface RecoveryOptions {
  /** Waits before each further attempt in milliseconds; their number bounds the attempts. */
  readonly delaysMs?: readonly number[] | undefined
  /**
   * Learns of a failure before the next attempt.
   * @param error - the failure.
   * @param origin - origin of the request.
   * @returns whether the route changed, which makes the next attempt start at once.
   */
  readonly onFailure?: ((error: Error, origin: string) => boolean) | undefined
}

/** The error itself and the failures it wraps; of several addresses that all failed, the first one counts. */
function chainOf(error: Error): Error[] {
  const chain: Error[] = []
  let current: unknown = error
  while (chain.length < 4 && current instanceof Error) {
    chain.push(current)
    current = current instanceof AggregateError ? current.errors[0] : current.cause
  }
  return chain
}

/** The first system or undici code an error or one of its causes carries. */
function codeOf(error: Error): string {
  for (const item of chainOf(error)) if ('code' in item && typeof item.code === 'string') return item.code
  return ''
}

/**
 * The port that refused a connection because no program listens on it.
 * @param error - a failed request.
 * @returns the port, or undefined for every other failure.
 */
export function refusedPort(error: Error): number | undefined {
  if (codeOf(error) !== 'ECONNREFUSED') return undefined
  for (const item of chainOf(error)) if ('port' in item && typeof item.port === 'number') return item.port
  return undefined
}

/**
 * Whether a request that failed with `error` before any answer may be sent again.
 * @param method - HTTP method.
 * @param hasBody - whether the request carries a body, which can be read once only.
 * @param error - the failure.
 * @returns true when the request was never sent, or when sending it twice has no effect on the server.
 */
export function isRecoverable(method: string, hasBody: boolean, error: Error): boolean {
  const code = codeOf(error)
  if (UNSENT_CODES.has(code) || TUNNEL_REFUSED.test(error.message)) return true
  return !hasBody && REPEATABLE_METHODS.has(method.toUpperCase()) && BROKEN_CODES.has(code)
}

/**
 * A dispatcher interceptor that repeats a request whose connection broke before the answer started. A request that
 * changes something on the server is repeated only when no connection was made.
 * @param options - waits and the failure hook.
 * @returns the interceptor for `Dispatcher.compose`.
 */
export function recoverConnections(options: RecoveryOptions = {}): Dispatcher.DispatcherComposeInterceptor {
  const delays = options.delaysMs ?? DEFAULT_DELAYS_MS
  return dispatch => (request, handler) => {
    const hasBody = request.body !== undefined && request.body !== null
    let attempt = 0
    const send = (): boolean => {
      let answered = false
      return dispatch(request, {
        onRequestStart: (controller, context) => handler.onRequestStart?.(controller, context),
        onRequestUpgrade: (controller, status, headers, socket) => {
          answered = true
          handler.onRequestUpgrade?.(controller, status, headers, socket)
        },
        onResponseStart: (controller, status, headers, message) => {
          answered = true
          handler.onResponseStart?.(controller, status, headers, message)
        },
        onResponseData: (controller, chunk) => handler.onResponseData?.(controller, chunk),
        onResponseEnd: (controller, trailers) => handler.onResponseEnd?.(controller, trailers),
        onResponseError: (controller, error) => {
          const delay = delays[attempt]
          // A caller that gave up aborts its controller; a failure to connect has none.
          const gaveUp = (): boolean => (controller as Dispatcher.DispatchController | null)?.aborted === true
          if (answered || gaveUp() || delay === undefined || !isRecoverable(request.method, hasBody, error)) {
            handler.onResponseError?.(controller, error)
            return
          }
          attempt += 1
          const changed = options.onFailure?.(error, String(request.origin)) === true
          setTimeout(() => {
            if (gaveUp()) {
              handler.onResponseError?.(controller, error)
              return
            }
            try {
              send()
            } catch (sendError) {
              handler.onResponseError?.(controller, sendError instanceof Error ? sendError : new Error(String(sendError)))
            }
          }, changed ? 0 : delay)
        },
      })
    }
    return send()
  }
}
