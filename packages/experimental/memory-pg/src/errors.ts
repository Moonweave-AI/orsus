/** Typed structured errors for PostgreSQL memory transactions and protocol gates. */

/** Base class for deterministic PostgreSQL memory engine failures. */
export class MemoryPgError extends Error {
  /** Machine-readable error code aligned with HTTP/domain semantics. */
  readonly code: string
  /** Suggested HTTP status code per Specification Section 20.2. */
  readonly httpStatus: number
  /** Optional structured diagnostics safe to log. */
  readonly details: Readonly<Record<string, unknown>>

  /**
   * Construct a typed memory storage error.
   * @param code - Stable machine-readable error code.
   * @param httpStatus - Mapped HTTP status code.
   * @param message - Actionable human-readable explanation.
   * @param details - Optional structured context without secrets.
   */
  constructor(
    code: string,
    httpStatus: number,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message)
    this.name = new.target.name
    this.code = code
    this.httpStatus = httpStatus
    this.details = details
  }
}

/** Raised when input violates schema, temporal, vector, or reference constraints (HTTP 422). */
export class ValidationError extends MemoryPgError {
  /**
   * Create a validation error.
   * @param message - Description of the invalid input.
   * @param details - Offending field metadata.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('VALIDATION_ERROR', 422, message, details)
  }
}

/** Raised on source-event content conflict, slot conflict, or optimistic version mismatch (HTTP 409). */
export class ConflictError extends MemoryPgError {
  /**
   * Create a conflict error.
   * @param message - Conflict description.
   * @param details - Conflicting identifiers or expected vs actual values.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('CONFLICT', 409, message, details)
  }
}

/** Rejects a source event retry whose namespace, session, or content differs. */
export class ObservationIdentityConflictError extends ConflictError {
  /** Create a conflict that omits details about the original observation. */
  constructor() {
    super('Source event cannot be reused with different content, namespace, or session')
  }
}

/** Raised when a worker attempts to commit with an expired lease, wrong owner, or stale fence (HTTP 409). */
export class StaleLeaseError extends MemoryPgError {
  /**
   * Create a stale lease or fence error.
   * @param message - Reason the job lease check failed.
   * @param details - Job id, claimed fence, and observed database status.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('STALE_LEASE', 409, message, details)
  }
}

/** Raised when scope deletion_epoch changed or a source was tombstoned after snapshot read (HTTP 409). */
export class DeletionEpochConflictError extends MemoryPgError {
  /**
   * Create a deletion-epoch conflict error.
   * @param message - Scope or source revocation description.
   * @param details - Expected vs current epoch or tombstoned source ids.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('DELETION_EPOCH_CONFLICT', 409, message, details)
  }
}

/** Raised when an active deletion read barrier blocks derived memory reads (HTTP 503). */
export class ReadBarrierActiveError extends MemoryPgError {
  /**
   * Create a read-barrier error.
   * @param message - Active barrier explanation.
   * @param details - Blocked scopes and barrier expiration timestamps.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('READ_BARRIER_ACTIVE', 503, message, details)
  }
}

/** Raised when a query or write attempts to mix incompatible embedding spaces or dimensions (HTTP 422). */
export class EmbeddingSpaceError extends MemoryPgError {
  /**
   * Create an embedding space integrity error.
   * @param message - Space or dimension mismatch explanation.
   * @param details - Embedding space id and dimension diagnostics.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('EMBEDDING_SPACE_ERROR', 422, message, details)
  }
}

/** Raised when an operation violates tenant/scope authorization or RLS session binding (HTTP 403). */
export class AuthorizationError extends MemoryPgError {
  /**
   * Create an authorization error.
   * @param message - Authorization violation explanation.
   * @param details - Scope or tenant context.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('FORBIDDEN', 403, message, details)
  }
}

/** Raised when a required scope or entity does not exist (HTTP 404). */
export class NotFoundError extends MemoryPgError {
  /**
   * Create a not-found error.
   * @param message - Missing resource explanation.
   * @param details - Resource identifiers.
   */
  constructor(message: string, details: Readonly<Record<string, unknown>> = {}) {
    super('NOT_FOUND', 404, message, details)
  }
}
