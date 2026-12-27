/** Typed structured errors for embedded SQLite memory storage aligned with Orsus pipeline codes. */

/** Machine-readable error codes compatible with Orsus MemoryPipelineError and HTTP status mapping. */
export type EmbeddedMemoryErrorCode =
  | 'IDEMPOTENCY_CONTENT_CONFLICT'
  | 'SOURCE_REVOKED'
  | 'SLOT_CONFLICT'
  | 'VERSION_CONFLICT'
  | 'STALE_LEASE'
  | 'EMBEDDING_SPACE_ERROR'
  | 'READ_BARRIER_ACTIVE'
  | 'VALIDATION_FAILED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'STORAGE_UNAVAILABLE'

const STATUS_BY_CODE: Readonly<Record<EmbeddedMemoryErrorCode, number>> = {
  IDEMPOTENCY_CONTENT_CONFLICT: 409,
  SOURCE_REVOKED: 409,
  SLOT_CONFLICT: 409,
  VERSION_CONFLICT: 409,
  STALE_LEASE: 409,
  EMBEDDING_SPACE_ERROR: 422,
  READ_BARRIER_ACTIVE: 503,
  VALIDATION_FAILED: 422,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  STORAGE_UNAVAILABLE: 503,
}

/** Deterministic typed failure raised by `@moonweaveai/orsus-experimental-memory-embedded`. */
export class EmbeddedMemoryError extends Error {
  /** Machine-readable error code aligned with Orsus pipeline error contracts. */
  readonly code: EmbeddedMemoryErrorCode
  /** Mapped HTTP status code per Specification Section 20.2. */
  readonly httpStatus: number
  /** Optional structured diagnostics safe to log (never contains credentials). */
  readonly details: Readonly<Record<string, unknown>>

  /**
   * Construct an embedded memory storage error.
   * @param code - Stable machine-readable error code.
   * @param message - Actionable human-readable explanation.
   * @param details - Optional structured context.
   */
  constructor(
    code: EmbeddedMemoryErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message)
    this.name = 'EmbeddedMemoryError'
    this.code = code
    this.httpStatus = STATUS_BY_CODE[code]
    this.details = details
  }
}
