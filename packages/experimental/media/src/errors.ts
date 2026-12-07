/**
 * Typed failures of `ctx.media`.
 * @module @moonweaveai/cantilune-experimental-media/errors
 */

/**
 * Stable failure codes. The union is closed; switch on it and end with `assertNever`.
 * `MEDIA_PROVIDER_REFUSED` is the settled identifier for a refused request; `reason` says who refused it.
 */
export type MediaErrorCode =
  | 'MEDIA_PROVIDER_REFUSED'
  | 'MEDIA_PROVIDER_NOT_CONFIGURED'
  | 'MEDIA_INVALID_PROVIDER'
  | 'MEDIA_UNSUPPORTED'
  | 'MEDIA_INVALID_REQUEST'
  | 'MEDIA_BUDGET_REFUSED'
  | 'MEDIA_PROVIDER_FAILED'
  | 'MEDIA_STORAGE_FAILED'
  | 'MEDIA_NOT_FOUND'

/** Who refused a request that failed with `MEDIA_PROVIDER_REFUSED`. */
export type MediaRefusalReason = 'policy' | 'provider'

/** A media failure with a stable code and a message safe to show to a model. */
export class MediaError extends Error {
  /** Stable failure code. */
  readonly code: MediaErrorCode
  /** Set when `code` is `MEDIA_PROVIDER_REFUSED`. */
  readonly reason?: MediaRefusalReason | undefined

  /**
   * @param code - stable failure code.
   * @param message - text for the model and the user; never a credential value or a Host path.
   * @param reason - refusal source for `MEDIA_PROVIDER_REFUSED`.
   * @param options - diagnostic cause for internal handling. The media service omits provider causes from its public errors.
   */
  constructor(code: MediaErrorCode, message: string, reason?: MediaRefusalReason, options?: { readonly cause?: unknown }) {
    super(message, options)
    this.name = 'MediaError'
    this.code = code
    this.reason = reason
  }
}

/**
 * Identify a media failure.
 * @param error - value caught from a media operation.
 * @returns whether the value is a {@link MediaError}.
 */
export function isMediaError(error: unknown): error is MediaError {
  return error instanceof MediaError
}
