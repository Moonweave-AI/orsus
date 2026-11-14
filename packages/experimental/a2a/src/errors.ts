/**
 * Typed failures of the A2A adapter and their JSON-RPC and HTTP spellings.
 * @module @moonweaveai/dsh-experimental-a2a/errors
 */

/** Every adapter failure code. Switch on `code`. */
export const A2A_ERROR_CODES = [
  'config-invalid',
  'parse-error',
  'invalid-request',
  'method-not-found',
  'invalid-params',
  'task-not-found',
  'task-not-cancelable',
  'unsupported-operation',
  'content-type-not-supported',
  'extended-card-not-configured',
  'version-not-supported',
  'unauthenticated',
  'rate-limited',
  'bus-rejected',
  'stopped',
  'peer-unknown',
  'peer-credential-missing',
  'peer-unreachable',
  'peer-response-invalid',
  'peer-rejected',
  'peer-denied',
] as const

/** Stable discriminant of {@link A2aError}. */
export type A2aErrorCode = (typeof A2A_ERROR_CODES)[number]

/** JSON-RPC error code of a code, following the A2A v1.0 error table; other failures use the server range. */
const RPC_CODES: Readonly<Record<A2aErrorCode, number>> = {
  'config-invalid': -32603,
  'parse-error': -32700,
  'invalid-request': -32600,
  'method-not-found': -32601,
  'invalid-params': -32602,
  'task-not-found': -32001,
  'task-not-cancelable': -32002,
  'unsupported-operation': -32004,
  'content-type-not-supported': -32005,
  'extended-card-not-configured': -32007,
  'version-not-supported': -32009,
  'unauthenticated': -32000,
  'rate-limited': -32000,
  'bus-rejected': -32000,
  'stopped': -32603,
  'peer-unknown': -32603,
  'peer-credential-missing': -32603,
  'peer-unreachable': -32603,
  'peer-response-invalid': -32603,
  'peer-rejected': -32603,
  'peer-denied': -32603,
}

/** Failure raised by the adapter. The message is safe to return to an external caller. */
export class A2aError extends Error {
  /** Stable code the caller can branch on. */
  readonly code: A2aErrorCode

  /**
   * @param code - stable discriminant.
   * @param message - what the external caller can change. It never names internal ids.
   */
  constructor(code: A2aErrorCode, message: string) {
    super(message)
    this.name = 'A2aError'
    this.code = code
  }

  /** The JSON-RPC `error.code` of this failure. */
  get rpcCode(): number {
    return RPC_CODES[this.code]
  }
}

/** Statuses of failures raised before or outside JSON-RPC dispatch; every other failure is a dispatched JSON-RPC error. */
const HTTP_STATUS: Readonly<Partial<Record<A2aErrorCode, number>>> = {
  'unauthenticated': 401,
  'rate-limited': 429,
  'parse-error': 400,
  'invalid-request': 400,
  'content-type-not-supported': 415,
  'stopped': 503,
}

/**
 * HTTP status for a failure.
 * Dispatched JSON-RPC failures answer with status 200 and an `error` object.
 * @param code - failure code.
 * @returns the status the HTTP binding uses.
 */
export function httpStatusOf(code: A2aErrorCode): number {
  return HTTP_STATUS[code] ?? 200
}
