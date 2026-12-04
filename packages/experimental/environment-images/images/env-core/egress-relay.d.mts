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

/**
 * Start every route on 127.0.0.1.
 * @param routes - routes to serve.
 * @returns handle whose `close()` stops every listener and connection.
 */
export function startRelay(routes: readonly RelayRoute[]): Promise<{ close(): Promise<void> }>
