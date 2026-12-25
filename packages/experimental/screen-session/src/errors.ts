/**
 * Structured error types raised by `ctx.screenSession`.
 * @module @moonweaveai/orsus-experimental-screen-session/errors
 */

import { HarnessError } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ApprovalId, DisplayId, ScreenSessionId, ScreenState } from './types.ts'

/**
 * Stable machine-routable failure codes for the screen-session subsystem.
 *
 * - `SCREEN_SESSION_NOT_FOUND`: referenced screen session or bound work Session does not exist.
 * - `SCREEN_SESSION_ALREADY_OPEN`: an active screen session is already bound to the target work Session.
 * - `SCREEN_SESSION_INVALID_STATE`: requested transition is not allowed from the session's current state.
 * - `SCREEN_SESSION_DISABLED`: a person switched full-screen computer use off.
 * - `SCREEN_SESSION_CLOSED`: operation requested after the screen session service disposed.
 * - `SCREEN_SESSION_INPUT_INVALID`: caller supplied an invalid or blank request, display, mark, or preference value.
 * - `SCREEN_DISPLAY_UNAVAILABLE`: no display provider is registered or no display is attached.
 * - `SCREEN_DISPLAY_NOT_FOUND`: requested display id does not match any attached display.
 * - `SCREEN_MODEL_NO_IMAGE_INPUT`: configured model route does not accept image inputs required for full-screen work.
 * - `SCREEN_REVIEW_MISMATCH`: `resolveReview()` supplied an approval id that does not match the active review.
 * - `SCREEN_MEMORY_UNAVAILABLE`: `ctx.memoryEngine` (or its required primitive) is not mounted for preference CRUD.
 * - `SCREEN_PREFERENCE_NOT_FOUND`: requested preference fact id does not match an active global preference.
 */
export type ScreenSessionErrorCode =
  | 'SCREEN_SESSION_NOT_FOUND'
  | 'SCREEN_SESSION_ALREADY_OPEN'
  | 'SCREEN_SESSION_INVALID_STATE'
  | 'SCREEN_SESSION_DISABLED'
  | 'SCREEN_SESSION_CLOSED'
  | 'SCREEN_SESSION_INPUT_INVALID'
  | 'SCREEN_DISPLAY_UNAVAILABLE'
  | 'SCREEN_DISPLAY_NOT_FOUND'
  | 'SCREEN_MODEL_NO_IMAGE_INPUT'
  | 'SCREEN_REVIEW_MISMATCH'
  | 'SCREEN_MEMORY_UNAVAILABLE'
  | 'SCREEN_PREFERENCE_NOT_FOUND'

/** Structured diagnostic context attached to a {@link ScreenSessionError}. */
export interface ScreenSessionErrorOptions extends ErrorOptions {
  /** Screen session id involved in the failure, when applicable. */
  readonly screenSessionId?: ScreenSessionId
  /** Bound work Session id involved in the failure, when applicable. */
  readonly sessionId?: SessionId
  /** Target display id involved in the failure, when applicable. */
  readonly displayId?: DisplayId
  /** Current state kind that rejected the transition, when applicable. */
  readonly state?: ScreenState['kind']
  /** Approval id involved in a review mismatch, when applicable. */
  readonly approvalId?: ApprovalId
  /** Memory preference fact id involved in the failure, when applicable. */
  readonly factId?: string
  /** Provider route involved in a model capability failure, when applicable. */
  readonly provider?: string
  /** Model id involved in a model capability failure, when applicable. */
  readonly model?: string
  /** Setting path or UI location the caller can update to resolve the failure. */
  readonly settingToChange?: string
}

/** Typed structured failure raised by `ctx.screenSession`. */
export class ScreenSessionError extends HarnessError {
  declare readonly code: ScreenSessionErrorCode
  /** Screen session id, or `undefined` when not scoped to one screen session. */
  readonly screenSessionId: ScreenSessionId | undefined
  /** Work Session id, or `undefined` when not scoped to one Session. */
  readonly sessionId: SessionId | undefined
  /** Display id, or `undefined` when not scoped to one display. */
  readonly displayId: DisplayId | undefined
  /** Observed state kind, or `undefined` for non-state failures. */
  readonly state: ScreenState['kind'] | undefined
  /** Approval id, or `undefined` unless a review mismatch occurred. */
  readonly approvalId: ApprovalId | undefined
  /** Memory fact id, or `undefined` unless a preference operation failed. */
  readonly factId: string | undefined
  /** Provider route, or `undefined` unless a model capability check failed. */
  readonly provider: string | undefined
  /** Model id, or `undefined` unless a model capability check failed. */
  readonly model: string | undefined
  /** Setting to adjust to fix the error, when actionable via settings. */
  readonly settingToChange: string | undefined

  /**
   * @param message - actionable description of what failed.
   * @param code - stable machine-routable failure code.
   * @param options - optional structured diagnostic context and causal error.
   */
  constructor(message: string, code: ScreenSessionErrorCode, options?: ScreenSessionErrorOptions) {
    super(message, code, options)
    this.name = 'ScreenSessionError'
    this.screenSessionId = options?.screenSessionId
    this.sessionId = options?.sessionId
    this.displayId = options?.displayId
    this.state = options?.state
    this.approvalId = options?.approvalId
    this.factId = options?.factId
    this.provider = options?.provider
    this.model = options?.model
    this.settingToChange = options?.settingToChange
  }
}
