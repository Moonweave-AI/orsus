/**
 * Structured error types and deterministic HTTP status mapping for the 8-stage memory pipeline.
 * Separates machine-readable failure codes from user-facing messages per Section 20.2.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/errors
 */

import { EmbeddedMemoryError, type EmbeddedMemoryErrorCode } from '@moonweaveai/orsus-experimental-memory-embedded'

/** Value of `details.reason` on the failure raised while memory's hourly model limit is used up. */
export const HOURLY_LIMIT_REASON = 'memory_hourly_limit'

/** Value of `details.reason` on the failure of a model call whose recall was cancelled or ran out of time. */
export const RECALL_ENDED_REASON = 'memory_recall_ended'

/** Exhaustive machine-readable failure codes mapped to HTTP statuses in Section 20.2. */
export type MemoryPipelineErrorCode =
  | 'INVALID_REQUEST'
  | 'VALIDATION_FAILED'
  | 'UNKNOWN_CONFIG_KEY'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN_SCOPE'
  | 'TENANT_MISMATCH'
  | 'VERIFIER_ROLE_REQUIRED'
  | 'NOT_FOUND'
  | 'IDEMPOTENCY_CONTENT_CONFLICT'
  | 'VERSION_CONFLICT'
  | 'SLOT_CONFLICT'
  | 'LEASE_EXPIRED'
  | 'SOURCE_REVOKED'
  | 'CAUSAL_LEAKAGE'
  | 'RATE_LIMITED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'LLM_NOT_CONFIGURED'
  | 'DEADLINE_EXCEEDED'
  | 'NEGATIVE_ACTIVATION_BASE'
  | 'HIGH_CARDINALITY_LABEL'
  | 'INTERNAL_INVARIANT'

/** HTTP status codes authorized by Section 20.2. */
export type MemoryApiHttpStatus = 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 503 | 504

/** Options accepted when constructing a {@link MemoryPipelineError}. */
export interface MemoryPipelineErrorOptions {
  readonly code: MemoryPipelineErrorCode
  readonly message: string
  readonly status?: MemoryApiHttpStatus | undefined
  readonly retryable?: boolean | undefined
  readonly retryAfterMs?: number | undefined
  readonly details?: Readonly<Record<string, unknown>> | undefined
  readonly cause?: unknown
}

const DEFAULT_STATUS_BY_CODE: Readonly<Record<MemoryPipelineErrorCode, MemoryApiHttpStatus>> = {
  INVALID_REQUEST: 400,
  VALIDATION_FAILED: 422,
  UNKNOWN_CONFIG_KEY: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN_SCOPE: 403,
  TENANT_MISMATCH: 403,
  VERIFIER_ROLE_REQUIRED: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONTENT_CONFLICT: 409,
  VERSION_CONFLICT: 409,
  SLOT_CONFLICT: 409,
  LEASE_EXPIRED: 409,
  SOURCE_REVOKED: 409,
  CAUSAL_LEAKAGE: 422,
  RATE_LIMITED: 429,
  DEPENDENCY_UNAVAILABLE: 503,
  LLM_NOT_CONFIGURED: 503,
  DEADLINE_EXCEEDED: 504,
  NEGATIVE_ACTIVATION_BASE: 422,
  HIGH_CARDINALITY_LABEL: 422,
  INTERNAL_INVARIANT: 500,
}

const DEFAULT_RETRYABLE_BY_CODE: Readonly<Record<MemoryPipelineErrorCode, boolean>> = {
  INVALID_REQUEST: false,
  VALIDATION_FAILED: false,
  UNKNOWN_CONFIG_KEY: false,
  UNAUTHENTICATED: false,
  FORBIDDEN_SCOPE: false,
  TENANT_MISMATCH: false,
  VERIFIER_ROLE_REQUIRED: false,
  NOT_FOUND: false,
  IDEMPOTENCY_CONTENT_CONFLICT: false,
  VERSION_CONFLICT: true,
  SLOT_CONFLICT: true,
  LEASE_EXPIRED: true,
  SOURCE_REVOKED: false,
  CAUSAL_LEAKAGE: false,
  RATE_LIMITED: true,
  DEPENDENCY_UNAVAILABLE: true,
  LLM_NOT_CONFIGURED: false,
  DEADLINE_EXCEEDED: true,
  NEGATIVE_ACTIVATION_BASE: false,
  HIGH_CARDINALITY_LABEL: false,
  INTERNAL_INVARIANT: false,
}

/** Local-store failures answer with the same codes as the PostgreSQL store. */
const PIPELINE_CODE_BY_EMBEDDED_CODE: Readonly<Record<EmbeddedMemoryErrorCode, MemoryPipelineErrorCode>> = {
  IDEMPOTENCY_CONTENT_CONFLICT: 'IDEMPOTENCY_CONTENT_CONFLICT',
  SOURCE_REVOKED: 'SOURCE_REVOKED',
  SLOT_CONFLICT: 'SLOT_CONFLICT',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  STALE_LEASE: 'LEASE_EXPIRED',
  EMBEDDING_SPACE_ERROR: 'VALIDATION_FAILED',
  READ_BARRIER_ACTIVE: 'DEPENDENCY_UNAVAILABLE',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  FORBIDDEN: 'FORBIDDEN_SCOPE',
  NOT_FOUND: 'NOT_FOUND',
  STORAGE_UNAVAILABLE: 'DEPENDENCY_UNAVAILABLE',
}

/** Serialized error envelope returned over the HTTP REST API. */
export interface SerializedPipelineError {
  readonly code: MemoryPipelineErrorCode
  readonly message: string
  readonly status: MemoryApiHttpStatus
  readonly retryable: boolean
  readonly retry_after_ms?: number | undefined
  readonly details?: Readonly<Record<string, unknown>> | undefined
  readonly request_id?: string | undefined
}

/**
 * Typed structured error emitted across all 8 pipeline stages and mapped cleanly to HTTP API status codes.
 */
export class MemoryPipelineError extends Error {
  /** Machine-readable failure code mapped deterministically to HTTP status. */
  readonly code: MemoryPipelineErrorCode
  /** HTTP status code for API responses (Section 20.2). */
  readonly status: MemoryApiHttpStatus
  /** Whether callers may safely retry this failure with backoff. */
  readonly retryable: boolean
  /** Optional retry delay hint in milliseconds (e.g. HTTP 429 Retry-After). */
  readonly retryAfterMs?: number | undefined
  /** Optional safe structured diagnostics excluding credentials or raw secrets. */
  readonly details?: Readonly<Record<string, unknown>> | undefined

  /**
   * Create a structured pipeline error with deterministic HTTP status and retry metadata.
   * @param options - machine error code, human description, optional status override, and structured details.
   */
  constructor(options: MemoryPipelineErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'MemoryPipelineError'
    this.code = options.code
    this.status = options.status ?? DEFAULT_STATUS_BY_CODE[options.code]
    this.retryable = options.retryable ?? DEFAULT_RETRYABLE_BY_CODE[options.code]
    this.retryAfterMs = options.retryAfterMs
    this.details = options.details
  }

  /**
   * Convert this error into a safe JSON payload that exposes no internal credentials or stack traces.
   * @param requestId - optional correlation identifier for the failing request.
   * @returns serialized API error object.
   */
  toApiBody(requestId?: string): SerializedPipelineError {
    return {
      code: this.code,
      message: this.message,
      status: this.status,
      retryable: this.retryable,
      ...(this.retryAfterMs === undefined ? {} : { retry_after_ms: this.retryAfterMs }),
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(requestId === undefined ? {} : { request_id: requestId }),
    }
  }
}

/** Structural reasons a resolver plan cannot be committed. */
export type ReconciliationFailureReason =
  | 'missing_decisions' | 'invalid_candidate' | 'unknown_candidate' | 'missing_candidate' | 'invalid_operation'
  | 'invalid_target' | 'missing_additional_targets' | 'invalid_additional_targets' | 'invalid_additional_target'
  | 'invalid_change_kind' | 'invalid_writer_target' | 'unmatched_state_change' | 'missing_target_record'
  | 'input_budget' | 'truncated_output' | 'invalid_response_syntax' | 'invalid_response_schema'
  | 'duplicate_mutation' | 'missing_state_predecessor' | 'state_change_precedes_target' | 'invalid_validity_interval'

type ReconciliationFailurePath = '$/operations/*/target_ref' | '$/operations/*/valid_until' | '$' | '$/decisions' | '$/decisions/*'
  | `$/decisions/*/${'op' | 'target' | 'target/ref' | 'change_kind' | 'additional_invalidate_refs' | 'additional_invalidate_refs/*'}`

/** Safe structural diagnostics for a rejected reconciliation plan. */
export class FactReconciliationError extends MemoryPipelineError {
  /** Fixed code for the condition that prevented the reconciliation plan from committing. */
  readonly reason: ReconciliationFailureReason
  /** Static JSON path for response failures, with wildcards in place of decision keys. */
  readonly path?: ReconciliationFailurePath | undefined

  /**
   * Create a reconciliation error without model text or source identifiers.
   * @param reason - Fixed structural failure code.
   * @param path - Static response JSON path, with wildcard row keys.
   */
  constructor(reason: ReconciliationFailureReason, path?: ReconciliationFailurePath) {
    super({
      code: 'VALIDATION_FAILED',
      message: 'Fact reconciliation did not produce a complete valid plan. The original observations are still stored.',
      details: { reason, ...(path === undefined ? {} : { path }) },
    })
    this.reason = reason
    this.path = path
  }
}

/**
 * Narrow an arbitrary caught value to a {@link MemoryPipelineError}, wrapping unexpected failures safely.
 * @param error - unknown thrown error value.
 * @returns structured {@link MemoryPipelineError}.
 */
export function toPipelineError(error: unknown): MemoryPipelineError {
  if (error instanceof MemoryPipelineError) return error
  if (error instanceof EmbeddedMemoryError) {
    return new MemoryPipelineError({
      code: PIPELINE_CODE_BY_EMBEDDED_CODE[error.code], message: error.message, details: error.details, cause: error,
    })
  }
  const message = error instanceof Error ? error.message : String(error)
  return new MemoryPipelineError({
    code: 'INTERNAL_INVARIANT',
    message,
    cause: error,
  })
}

const RECOVERABLE_STRUCTURED_OUTPUT_CODES: ReadonlySet<string> = new Set([
  'TRUNCATED_OUTPUT',
  'OUTPUT_TRUNCATED',
  'VALIDATION_FAILED',
  'SCHEMA_VALIDATION_FAILED',
  'SCHEMA_VIOLATION',
  'LLM_OUTPUT_INVALID',
  'INVALID_JSON',
])

/**
 * Whether a model-call failure is a malformed or truncated structured output that the caller may
 * recover from by splitting its input or skipping one derived record. Configuration, auth, and
 * transport failures (including `LLM_NOT_CONFIGURED`) are never recoverable.
 * @param err - error thrown by a model port call.
 * @returns true for recoverable structured-output failures.
 */
export function isRecoverableStructuredOutputError(err: unknown): boolean {
  if (err instanceof MemoryPipelineError) return err.code === 'VALIDATION_FAILED'
  if (typeof err !== 'object' || err === null || !('code' in err)) return false
  const code = err.code
  return typeof code === 'string' && RECOVERABLE_STRUCTURED_OUTPUT_CODES.has(code)
}
