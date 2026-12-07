/**
 * Session event declaration of the heartbeat plugin.
 * @module @moonweaveai/cantilune-experimental-heartbeat/session-events
 */

import type { HeartbeatTickData } from './types.ts'

declare module '@moonweaveai/cantilune-session/types' {
  interface SessionEventMap {
    /**
     * A heartbeat tick that ran in this thread ended. Ignorable: the record is a log entry and no model request
     * reads it, so a reader that does not know the type skips it. A `nothing-to-report` record marks a silent
     * tick that conversation views may collapse.
     */
    'heartbeat/tick': HeartbeatTickData
  }
}

export {}
