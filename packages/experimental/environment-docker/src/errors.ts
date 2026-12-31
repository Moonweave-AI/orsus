/**
 * Failures of the container Engine API client.
 * @module @moonweaveai/orsus-experimental-environment-docker/errors
 */

/** Failure classes of one Engine API request. */
export type EngineErrorKind = 'unreachable' | 'timeout' | 'api' | 'protocol'

/**
 * Failure of one Engine API request. `message` names the operation and the failure class only, so it
 * never carries the socket path or Host paths the engine echoes in its own error text; that text
 * stays in {@link EngineError.detail} for operators.
 */
export class EngineError extends Error {
  /** Short label of the failed request, for example `create exec`. */
  readonly operation: string
  /** Failure class. */
  readonly kind: EngineErrorKind
  /** HTTP status of an `api` failure; `undefined` for the other classes. */
  readonly status: number | undefined
  /** Engine-supplied explanation, possibly containing Host paths; never include it in model-visible text. */
  readonly detail: string | undefined

  /**
   * @param operation - short label of the failed request, for example `create container`.
   * @param kind - failure class.
   * @param options - HTTP status, engine explanation, and causal error.
   */
  constructor(
    operation: string,
    kind: EngineErrorKind,
    options?: { readonly status?: number | undefined; readonly detail?: string | undefined; readonly cause?: unknown },
  ) {
    super(describe(operation, kind, options?.status), options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'EngineError'
    this.operation = operation
    this.kind = kind
    this.status = options?.status
    this.detail = options?.detail
  }
}

const MESSAGES: Record<EngineErrorKind, (operation: string, status: number | undefined) => string> = {
  unreachable: operation => `Container engine is not reachable (${operation}).`,
  timeout: operation => `Container engine did not answer in time (${operation}).`,
  api: (operation, status) => `Container engine rejected ${operation} with status ${status}.`,
  protocol: operation => `Container engine sent an unexpected response (${operation}).`,
}

function describe(operation: string, kind: EngineErrorKind, status: number | undefined): string {
  return MESSAGES[kind](operation, status)
}

/** Failure classes of the egress tunnel. */
export type TunnelErrorKind = 'exec' | 'exited' | 'ready-timeout' | 'protocol' | 'lost'

/**
 * Failure of the egress tunnel of one environment. `message` names the failure class only; it carries no Host path, no
 * in-container path, and no Engine text, so it is safe to show to a model.
 */
export class TunnelError extends Error {
  /** Failure class. */
  readonly kind: TunnelErrorKind

  /**
   * @param kind - failure class.
   * @param options - causal error, kept for operators.
   */
  constructor(kind: TunnelErrorKind, options?: { readonly cause?: unknown }) {
    super(TUNNEL_MESSAGES[kind], options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'TunnelError'
    this.kind = kind
  }
}

const TUNNEL_MESSAGES: Record<TunnelErrorKind, string> = {
  exec: 'The egress relay could not be started in the container.',
  exited: 'The egress relay exited before it was ready.',
  'ready-timeout': 'The egress relay did not become ready in time.',
  protocol: 'The egress relay sent an invalid frame.',
  lost: 'The egress relay ended and could not be restarted.',
}
