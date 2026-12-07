/**
 * Typed failures of the literature funnel.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/errors
 */

import { HarnessError } from '@moonweaveai/cantilune-llm'

/**
 * Stable machine-routable failure codes of the funnel.
 *
 * - `LITERATURE_INPUT_INVALID`: a request field is malformed or out of range.
 * - `LITERATURE_WATCH_NOT_FOUND`: no watch has the id.
 * - `LITERATURE_PAPER_NOT_FOUND`: no paper has the key.
 * - `LITERATURE_SOURCE_FAILED`: a watched source was unreachable, refused, or answered with unusable content.
 * - `LITERATURE_CAMPAIGN_INACTIVE`: the watch names a campaign that is not active.
 * - `LITERATURE_NO_FULL_TEXT`: every enabled extraction route failed; the message lists each route's code.
 * - `LITERATURE_EXTRACTOR_UNAVAILABLE`: a PDF route needs a document extractor and none is installed.
 * - `LITERATURE_ARCHIVE_INVALID`: an arXiv archive was malformed, held no TeX, or exceeded a configured bound.
 * - `LITERATURE_FETCH_FAILED`: the web fetch service failed, answered a non-success status, or exceeded a bound.
 * - `LITERATURE_CLAIM_ORIGIN_UNAVAILABLE`: no Session could be named as the origin of the claims.
 * - `LITERATURE_DATABASE_FAILED`: the Space literature database refused a write.
 * - `LITERATURE_NOTIFY_FAILED`: the intervention service refused a notification.
 * - `LITERATURE_CLOSED`: the service was disposed.
 */
export type LiteratureErrorCode =
  | 'LITERATURE_INPUT_INVALID'
  | 'LITERATURE_WATCH_NOT_FOUND'
  | 'LITERATURE_PAPER_NOT_FOUND'
  | 'LITERATURE_SOURCE_FAILED'
  | 'LITERATURE_CAMPAIGN_INACTIVE'
  | 'LITERATURE_NO_FULL_TEXT'
  | 'LITERATURE_EXTRACTOR_UNAVAILABLE'
  | 'LITERATURE_ARCHIVE_INVALID'
  | 'LITERATURE_FETCH_FAILED'
  | 'LITERATURE_CLAIM_ORIGIN_UNAVAILABLE'
  | 'LITERATURE_DATABASE_FAILED'
  | 'LITERATURE_NOTIFY_FAILED'
  | 'LITERATURE_CLOSED'

/** Structured failure of the literature funnel. Messages never contain URLs, credentials, or Host paths. */
export class LiteratureError extends HarnessError {
  declare readonly code: LiteratureErrorCode

  /**
   * @param message - actionable description without URLs, credentials, or Host paths.
   * @param code - stable failure code.
   * @param options - causal error.
   */
  constructor(message: string, code: LiteratureErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'LiteratureError'
  }
}

/**
 * Read the stable code a failure carries.
 * @param error - any thrown value.
 * @returns the code of a harness error, otherwise `UNKNOWN`.
 */
export function failureCode(error: unknown): string {
  return error instanceof HarnessError ? error.code : 'UNKNOWN'
}
