/**
 * Session and Cordis event declarations of Agent environment binding.
 * @module @moonweaveai/cantilune-experimental-environment/session-events
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type { EnvironmentBoundData, EnvironmentChangedData } from './binding-types.ts'

declare module '@moonweaveai/cantilune-session/types' {
  interface SessionEventMap {
    /**
     * The Agent's Session was bound to an environment. Required on read: the facts decide which
     * world the model's tools run in, so a reader that does not know the event must refuse the Session
     * instead of resuming it in the wrong world. The latest `environment/bound` or `environment/changed`
     * record is the binding the next request shows the model.
     */
    'environment/bound': EnvironmentBoundData
    /**
     * The binding changed at a turn boundary, or the Agent was released to its ordinary Host world.
     * Required on read for the same reason as `environment/bound`.
     */
    'environment/changed': EnvironmentChangedData
  }
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * A Session committed `environment/bound` to its durable log.
     * @mode emit
     * @param sessionId - the Session that was bound.
     * @param data - the logged environment facts.
     */
    'environment/bound'(sessionId: SessionId, data: EnvironmentBoundData): void
    /**
     * A Session committed `environment/changed` to its durable log.
     * @mode emit
     * @param sessionId - the Session whose binding changed.
     * @param data - the logged change.
     */
    'environment/changed'(sessionId: SessionId, data: EnvironmentChangedData): void
  }
}

export {}
