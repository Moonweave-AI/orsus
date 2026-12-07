/**
 * Session and Cordis event declarations of human takeover of an Agent's environment.
 * @module @moonweaveai/cantilune-experimental-client-ui-environment-view/session-events
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import type { TakeoverId, ViewSurface } from './types.ts'

/** Why a takeover returned control to the Agent. */
export type EnvironmentTakeoverReturnReason = 'human' | 'timeout' | 'released'

/** Payload of `environment/takeover` when a human took the environment over. */
export interface EnvironmentTakeoverStartedData {
  /** Discriminator. */
  readonly phase: 'started'
  /** Identity that pairs this record with its return. */
  readonly takeoverId: TakeoverId
  /** Surface the human took over. */
  readonly surface: ViewSurface
  /** Environment bound to the Session when the takeover started. */
  readonly environmentId: EnvironmentId
}

/** Payload of `environment/takeover` when control returned to the Agent. */
export interface EnvironmentTakeoverReturnedData {
  /** Discriminator. */
  readonly phase: 'returned'
  /** Identity of the takeover that ended. */
  readonly takeoverId: TakeoverId
  /** Surface the human had taken over. */
  readonly surface: ViewSurface
  /** Environment bound to the Session when the takeover started. */
  readonly environmentId: EnvironmentId
  /** Why control returned. */
  readonly reason: EnvironmentTakeoverReturnReason
  /** Milliseconds from start to return. */
  readonly durationMs: number
  /** Text of the takeover summary; absent when no summarizer is registered or none produced text. */
  readonly summary?: string
}

/** Payload of the `environment/takeover` Session event. */
export type EnvironmentTakeoverData = EnvironmentTakeoverStartedData | EnvironmentTakeoverReturnedData

declare module '@moonweaveai/cantilune-session/types' {
  interface SessionEventMap {
    /**
     * A human took over the Agent's environment, or control returned to the Agent. A `started` record without a
     * later `returned` record means the Host stopped during the takeover. Required on read: the record decides
     * whether the environment changed outside the Agent's own actions, so a reader that does not know it must
     * refuse the Session.
     */
    'environment/takeover': EnvironmentTakeoverData
  }
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * A Session committed `environment/takeover` to its durable log.
     * @mode emit
     * @param sessionId - the Session whose environment changed hands.
     * @param data - the logged takeover record.
     */
    'environment/takeover'(sessionId: SessionId, data: EnvironmentTakeoverData): void
  }
}

export {}
