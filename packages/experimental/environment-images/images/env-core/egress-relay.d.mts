/** One relay route: a loopback port forwarded to a Unix socket. */
export interface RelayRoute {
  /** `'tcp'` copies streams; `'dns'` maps UDP datagrams to length-prefixed stream messages. */
  readonly kind: 'tcp' | 'dns'
  /** Loopback port. */
  readonly port: number
  /** Absolute Unix socket path. */
  readonly socket: string
}

/**
 * Parse `<kind>:<port>=<socket path>` route arguments.
 * @param argv - route arguments.
 * @returns the routes.
 * @throws Error when none is given or one is malformed.
 */
export function parseRoutes(argv: readonly string[]): RelayRoute[]

/** Options accepted by {@link startRelay}. */
export interface StartRelayOptions {
  /** Idle timeout in milliseconds before a TCP relay pair is closed. */
  readonly tcpIdleTimeoutMs?: number | undefined
}

/** Running relay handle returned by {@link startRelay}. */
export interface RelayHandle {
  /** Bound loopback ports in route order. */
  readonly ports: readonly number[]
  /** Stop every listener and active connection. */
  close(): Promise<void>
}

/**
 * Start every route on 127.0.0.1. Port `0` lets the operating system assign an ephemeral port, reported in `ports`.
 * @param routes - routes to serve.
 * @param options - optional TCP idle timeout override.
 * @returns handle exposing bound ports and whose `close()` stops every listener and connection.
 */
export function startRelay(routes: readonly RelayRoute[], options?: StartRelayOptions): Promise<RelayHandle>
