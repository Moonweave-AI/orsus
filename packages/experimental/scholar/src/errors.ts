/**
 * Typed structured errors raised by `ctx.scholar`.
 * @module @moonweaveai/cantilune-experimental-scholar/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'
import type { ScholarSource } from './ids.ts'

/**
 * Stable machine-routable failure codes of the scholar service.
 *
 * - `SCHOLAR_INPUT_INVALID`: a request field is malformed or out of range.
 * - `SCHOLAR_SOURCE_DISABLED`: the source is not in the configured `enabledSources`.
 * - `SCHOLAR_OPERATION_UNSUPPORTED`: the source does not offer the operation.
 * - `SCHOLAR_NOT_FOUND`: the source answered 404 for the requested record.
 * - `SCHOLAR_RATE_LIMITED`: the source kept answering 429 or 503 past the retry budget, or asked to wait longer than `maxBackoffMs`.
 * - `SCHOLAR_HTTP_ERROR`: the source answered with another error status.
 * - `SCHOLAR_RESPONSE_INVALID`: the response body could not be parsed into the expected fields.
 * - `SCHOLAR_TOO_LARGE`: the response body exceeded the configured size limit.
 * - `SCHOLAR_TRANSPORT_FAILED`: the request failed before a response arrived, or a redirect left the source's hosts.
 * - `SCHOLAR_ABORTED`: the caller's abort signal fired.
 * - `SCHOLAR_CLOSED`: the service was disposed.
 * - `SCHOLAR_CACHE_FAILED`: the `scholar_cache` store failed to read, write, or delete a row; the cause names the store failure.
 */
export type ScholarErrorCode =
  | 'SCHOLAR_INPUT_INVALID'
  | 'SCHOLAR_SOURCE_DISABLED'
  | 'SCHOLAR_OPERATION_UNSUPPORTED'
  | 'SCHOLAR_NOT_FOUND'
  | 'SCHOLAR_RATE_LIMITED'
  | 'SCHOLAR_HTTP_ERROR'
  | 'SCHOLAR_RESPONSE_INVALID'
  | 'SCHOLAR_TOO_LARGE'
  | 'SCHOLAR_TRANSPORT_FAILED'
  | 'SCHOLAR_ABORTED'
  | 'SCHOLAR_CLOSED'
  | 'SCHOLAR_CACHE_FAILED'

/** Structured diagnostic fields attached to a {@link ScholarError}. */
export interface ScholarErrorOptions extends ErrorOptions {
  /** Source the failure concerns. */
  readonly source?: ScholarSource | undefined
  /** HTTP status of the failing response. */
  readonly status?: number | undefined
  /** Milliseconds the source asked the caller to wait, on `SCHOLAR_RATE_LIMITED`. */
  readonly retryAfterMs?: number | undefined
}

/** Structured failure raised by `ctx.scholar`. Messages name the source and status, never URLs, query text, or the contact address. */
export class ScholarError extends HarnessError {
  declare readonly code: ScholarErrorCode
  /** Source the failure concerns, or `undefined`. */
  readonly source: ScholarSource | undefined
  /** HTTP status of the failing response, or `undefined`. */
  readonly status: number | undefined
  /** Milliseconds the source asked the caller to wait, or `undefined`. */
  readonly retryAfterMs: number | undefined

  /**
   * @param message - actionable description that contains no URLs, Host paths, or contact address.
   * @param code - stable failure code.
   * @param options - structured diagnostic fields and causal error.
   */
  constructor(message: string, code: ScholarErrorCode, options?: ScholarErrorOptions) {
    super(message, code, options)
    this.name = 'ScholarError'
    this.source = options?.source
    this.status = options?.status
    this.retryAfterMs = options?.retryAfterMs
  }
}
