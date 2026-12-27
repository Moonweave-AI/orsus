/**
 * Error vocabulary for the storage hub and its backends.
 * @module @moonweaveai/orsus-storage/src/error
 */

/** Discriminant codes carried by every {@link StorageError}. */
export type StorageErrorCode =
  | 'backend-not-found'
  | 'form-not-mounted'
  | 'duplicate-backend'
  | 'duplicate-mount'
  | 'version-mismatch'
  | 'migration-unsupported'
  | 'malformed-medium'
  | 'commit-uncertain'
  | 'closed'
  /** Another process keeps the medium locked beyond the configured waiting time. */
  | 'busy'
  /** The medium cannot be read as what it should be, for example a zero-filled file. */
  | 'damaged'
  /** Another program owns the medium for as long as it runs. */
  | 'in-use'

/**
 * Error thrown by the hub and by backend implementations. The `code` is the
 * stable contract consumers may switch on; `message` is diagnostic prose.
 */
export class StorageError extends Error {
  override readonly name = 'StorageError'

  /**
   * @param code - Stable discriminant for the failure class.
   * @param message - Human-readable diagnostic detail.
   * @param options - Standard error options (`cause`).
   */
  constructor(
    readonly code: StorageErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}
