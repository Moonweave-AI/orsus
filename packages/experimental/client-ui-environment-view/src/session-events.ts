/**
 * Session and Cordis event declarations of human takeover across host, environment, and browser-tab computer targets.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/session-events
 */

import type {
  ComputerTakeoverReason,
  ComputerTakeoverReturnReason,
  ComputerTakeoverTarget,
  EnvironmentId,
} from '@moonweaveai/orsus-experimental-environment'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { TakeoverId, ViewSurface } from './types.ts'

export type { ComputerTakeoverReason, ComputerTakeoverReturnReason, ComputerTakeoverTarget }

/** Payload of `computer/takeover` when a human acquired control of a computer target. */
export interface ComputerTakeoverStartedData {
  /** Discriminator. */
  readonly phase: 'started'
  /** Identity that pairs this record with its return. */
  readonly takeoverId: TakeoverId
  /** Computer target the human took over (`'host'`, `'environment'`, or `'tab'`). */
  readonly target: ComputerTakeoverTarget
  /** Why the human took control (`'mouse'`, `'keyboard'`, `'manual'`, or `'signin'`). */
  readonly reason: ComputerTakeoverReason
  /** Epoch milliseconds when the takeover started. */
  readonly startedAt: number
  /** Surface the human took over (`'browser'` or `'desktop'`), when a view surface applies. */
  readonly surface?: ViewSurface
  /** Environment bound to the Session when `target` is `'environment'`. */
  readonly environmentId?: EnvironmentId
}

/** Payload of `computer/takeover` when control returned to the Agent. */
export interface ComputerTakeoverReturnedData {
  /** Discriminator. */
  readonly phase: 'returned'
  /** Identity of the takeover that ended. */
  readonly takeoverId: TakeoverId
  /** Computer target the human had taken over (`'host'`, `'environment'`, or `'tab'`). */
  readonly target: ComputerTakeoverTarget
  /** Why the human took control (`'mouse'`, `'keyboard'`, `'manual'`, or `'signin'`). */
  readonly reason: ComputerTakeoverReason
  /** Why control returned to the Agent (`'human'`, `'timeout'`, or `'released'`). */
  readonly returnReason: ComputerTakeoverReturnReason
  /** Epoch milliseconds when the takeover started. */
  readonly startedAt: number
  /** Epoch milliseconds when control returned. */
  readonly endedAt: number
  /** Milliseconds from `startedAt` to `endedAt`. */
  readonly durationMs: number
  /** Surface the human had taken over (`'browser'` or `'desktop'`), when a view surface applies. */
  readonly surface?: ViewSurface
  /** Environment bound to the Session when `target` is `'environment'`. */
  readonly environmentId?: EnvironmentId
  /** Text of the takeover summary; absent when no summarizer is registered or none produced text. */
  readonly summary?: string
}

/** Payload of the `computer/takeover` Session event. */
export type ComputerTakeoverData = ComputerTakeoverStartedData | ComputerTakeoverReturnedData

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * A human took over a computer target (`'host'`, `'environment'`, or `'tab'`), or control returned to the Agent.
     * A `started` record without a later `returned` record means the Host stopped during the takeover. Required on
     * read: the record decides whether the target changed outside the Agent's own actions, so a reader that does not
     * know it must refuse the Session.
     */
    'computer/takeover': ComputerTakeoverData
  }
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * A Session committed `computer/takeover` to its durable log.
     * @mode emit
     * @param sessionId - the Session whose computer target changed hands.
     * @param data - the logged takeover record.
     */
    'computer/takeover'(sessionId: SessionId, data: ComputerTakeoverData): void
  }
}

export {}
