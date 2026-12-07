/**
 * Typed structured errors raised by `ctx.zotero`.
 * @module @moonweaveai/cantilune-experimental-scholar/zotero/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable machine-routable failure codes of the Zotero service.
 *
 * - `ZOTERO_INPUT_INVALID`: a request field is malformed or out of range.
 * - `ZOTERO_APPROVAL_REQUIRED`: a write carried no approval, or the approval was recorded for different content or already used.
 * - `ZOTERO_CREDENTIAL_MISSING`: the API key reference has no value for the caller.
 * - `ZOTERO_FORBIDDEN`: Zotero answered 401 or 403; the key is invalid or lacks access to the library.
 * - `ZOTERO_NOT_FOUND`: Zotero answered 404.
 * - `ZOTERO_CONFLICT`: Zotero answered 412 because the library changed after the version the caller named, or a paged read
 *   saw the library change.
 * - `ZOTERO_WRITE_REJECTED`: Zotero accepted the request but refused the object.
 * - `ZOTERO_RATE_LIMITED`: Zotero kept answering 429 or 503 past the retry budget, or asked to wait longer than `maxBackoffMs`.
 * - `ZOTERO_HTTP_ERROR`: Zotero answered with another error status.
 * - `ZOTERO_RESPONSE_INVALID`: the response body could not be parsed into the expected fields.
 * - `ZOTERO_TOO_LARGE`: the response body exceeded the configured size limit.
 * - `ZOTERO_TRANSPORT_FAILED`: the request failed before a response arrived, or the server redirected.
 * - `ZOTERO_ABORTED`: the caller's abort signal fired.
 * - `ZOTERO_CLOSED`: the service was disposed.
 */
export type ZoteroErrorCode =
  | 'ZOTERO_INPUT_INVALID'
  | 'ZOTERO_APPROVAL_REQUIRED'
  | 'ZOTERO_CREDENTIAL_MISSING'
  | 'ZOTERO_FORBIDDEN'
  | 'ZOTERO_NOT_FOUND'
  | 'ZOTERO_CONFLICT'
  | 'ZOTERO_WRITE_REJECTED'
  | 'ZOTERO_RATE_LIMITED'
  | 'ZOTERO_HTTP_ERROR'
  | 'ZOTERO_RESPONSE_INVALID'
  | 'ZOTERO_TOO_LARGE'
  | 'ZOTERO_TRANSPORT_FAILED'
  | 'ZOTERO_ABORTED'
  | 'ZOTERO_CLOSED'

/** Structured diagnostic fields attached to a {@link ZoteroError}. */
export interface ZoteroErrorOptions {
  /** HTTP status of the failing response. */
  readonly status?: number | undefined
  /** Milliseconds Zotero asked the caller to wait, on `ZOTERO_RATE_LIMITED`. */
  readonly retryAfterMs?: number | undefined
}

/**
 * Structured failure raised by `ctx.zotero`. Messages name the status and the credential reference, never URLs, the API key,
 * request headers, or library content. The error carries no `cause`, because a transport failure object can hold the request.
 */
export class ZoteroError extends HarnessError {
  declare readonly code: ZoteroErrorCode
  /** HTTP status of the failing response, or `undefined`. */
  readonly status: number | undefined
  /** Milliseconds Zotero asked the caller to wait, or `undefined`. */
  readonly retryAfterMs: number | undefined

  /**
   * @param message - actionable description that contains no URLs, Host paths, or credential values.
   * @param code - stable failure code.
   * @param options - structured diagnostic fields.
   */
  constructor(message: string, code: ZoteroErrorCode, options?: ZoteroErrorOptions) {
    super(message, code)
    this.name = 'ZoteroError'
    this.status = options?.status
    this.retryAfterMs = options?.retryAfterMs
  }
}
