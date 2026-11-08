/**
 * Stable failures for the local message stream.
 * Tool and JSON-RPC callers see the code, never SQL, paths, or key material.
 */

export const MESSAGE_ERROR_CODES = [
  'invalid_argument',
  'permission_required',
  'scope_denied',
  'source_busy',
  'unsupported_client',
  'snapshot_inconsistent',
  'key_mismatch',
  'decode_failed',
  'history_gap',
  'media_unavailable',
  'cursor_expired',
  'rate_limited',
  'store_full',
  'stale_delivery',
  'version_mismatch',
] as const

export type MessageErrorCode = (typeof MESSAGE_ERROR_CODES)[number]

/** A refused message-stream operation. */
export class MessageError extends Error {
  /**
   * @param code - stable machine-readable failure.
   * @param message - caller-safe explanation.
   * @param retryable - whether the same request may succeed later.
   */
  constructor(
    readonly code: MessageErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'MessageError'
  }
}

/**
 * Map a SQLite failure onto a store error without leaking the statement.
 * @param error - the driver failure.
 * @returns a message-stream error.
 */
export function storeFailure(error: unknown): MessageError {
  const text = error instanceof Error ? error.message : String(error)
  if (/disk|full|readonly|unable to open/i.test(text)) {
    return new MessageError('store_full', 'The message store cannot accept more writes.', true)
  }
  return new MessageError('decode_failed', 'The message store rejected the write.')
}
