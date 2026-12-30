/**
 * Session log event augmentations (`screen/opened`, `screen/closed`) and root-bus
 * Cordis event declarations (`screen/state`) for full-screen computer-use sessions.
 * @module @moonweaveai/orsus-experimental-screen-session/events
 */

import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  ScreenOutcome,
  ScreenSessionActor,
  ScreenSessionId,
  ScreenSessionSpec,
  ScreenState,
  StopReason,
} from './types.ts'

/** Durable payload of the `screen/opened` Session event. */
export interface ScreenOpenedEventData {
  /** Full-screen session identifier pairing this open record with `screen/closed`. */
  readonly screenSessionId: ScreenSessionId
  /** Fully resolved specification active for the full-screen span (agent, display, speed, session). */
  readonly spec: ScreenSessionSpec
  /** Principal that opened the full-screen session. */
  readonly actor: ScreenSessionActor
}

/** Durable payload of the `screen/closed` Session event. */
export interface ScreenClosedEventData {
  /** Full-screen session identifier matching the opening `screen/opened` event. */
  readonly screenSessionId: ScreenSessionId
  /** Terminal outcome of the full-screen span (`done`, `stopped`, or `failed`). */
  readonly outcome: ScreenOutcome
  /** Structured stop reason when `outcome` is `'stopped'`. */
  readonly stopReason?: StopReason
  /** Principal that stopped or closed the session, when explicitly supplied. */
  readonly actor?: ScreenSessionActor
  /** Optional final result summary reported when the session finished. */
  readonly summary?: string
  /**
   * Present when stopped while the last dispatched input was unverified; states that the
   * input may have reached the display and nothing is retried.
   */
  readonly unverifiedInputNotice?: string
}

/** Root-bus notification emitted on `screen/state` for the screen bar and overlay windows. */
export interface ScreenStateEvent {
  /** Full-screen session whose state, visibility, or stop-chord hint changed. */
  readonly id: ScreenSessionId
  /** Bound work Session identifier. */
  readonly session: SessionId
  /** Current state machine variant. */
  readonly state: ScreenState
  /** True when the bar is collapsed to the orb while the session state continues unchanged. */
  readonly hidden: boolean
  /** True while the first Escape press is waiting for a second Escape within `stopChordMs`. */
  readonly stopHint: boolean
  /** Epoch milliseconds when the single-Escape hint window expires; absent when `stopHint` is false. */
  readonly stopHintExpiresAt?: number
  /** Epoch milliseconds when active `teaching` marks expire automatically; absent outside `teaching`. */
  readonly teachMarksExpiresAt?: number
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * A full-screen session on the person's computer opened and bound to this Session.
     * Required on read: explains that subsequent turns act on the named display with the
     * resolved agent and speed profile, so an older reader must not silently skip it.
     */
    'screen/opened': ScreenOpenedEventData
    /**
     * The full-screen session bound to this Session closed with its terminal outcome and
     * optional unverified-input notice. Required on read: marks the end of the full-screen
     * span and preserves whether an unverified input was in flight at stop.
     */
    'screen/closed': ScreenClosedEventData
  }
}

/** Root-bus notification emitted on `screen/reveal` when an existing screen session is explicitly revealed. */
export interface ScreenRevealEvent {
  /** Full-screen session whose floating bar should be revealed. */
  readonly id: ScreenSessionId
  /** Bound work Session identifier. */
  readonly session: SessionId
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Root-bus state transition, orb visibility change, or stop-chord hint update for one
     * full-screen session. Drives the screen bar and overlay windows; never written to the
     * Session log.
     * @param event - latest screen session id, state machine variant, and orb visibility flag.
     * @mode emit
     */
    'screen/state'(event: ScreenStateEvent): void
    /**
     * Root-bus request to reveal the floating bar for an already-open screen session.
     * @param event - screen session id and bound work Session identifier to reveal.
     * @mode emit
     */
    'screen/reveal'(event: ScreenRevealEvent): void
  }
}

export {}
