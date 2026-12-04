/**
 * Failures of the container Engine API client.
 * @module @moonweaveai/dsh-experimental-environment-docker/errors
 */

import { RemoteHelperTransportError } from '@moonweaveai/dsh-remote-helper'

/** Failure classes of one Engine API request. */
export type EngineErrorKind = 'unreachable' | 'timeout' | 'api' | 'protocol'

/**
 * Failure of one Engine API request. `message` names the operation and the failure class only, so it
 * never carries the socket path or Host paths the engine echoes in its own error text; that text
 * stays in {@link EngineError.detail} for operators.
 */
export class EngineError extends Error {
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

/**
 * A helper data stream was requested from a Docker environment whose `dataStreams` mode is `admin-only`:
 * the Engine cannot deliver bind-mounted Unix sockets to the Host (Colima, Docker Desktop, OrbStack,
 * Windows). Administrative requests over exec-stdio still work; processes, terminals, and PTC runs
 * that need a data stream do not. The message names no Host path.
 */
export class DockerStreamsUnavailableError extends RemoteHelperTransportError {
  /** Creates the failure for one stream open. */
  constructor() {
    super(
      'This Docker environment carries only administrative helper requests: the container engine cannot deliver Unix sockets to the Host, so process, terminal, and PTC streams are unavailable. Run the environment on a Linux Docker engine (`dataStreams: sockets`) or use an SSH environment.',
      'TRANSPORT_STREAM_FAILED',
    )
    this.name = 'DockerStreamsUnavailableError'
  }
}
