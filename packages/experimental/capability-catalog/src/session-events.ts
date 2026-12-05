/**
 * Session event declaration of the capability install.
 * @module @moonweaveai/dsh-experimental-capability-catalog/session-events
 */

import type { CapabilityInstalledData } from './install-types.ts'

declare module '@moonweaveai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * A capability was installed for this Agent after an approval. Required on read: the record states which
     * packages the Agent's composition gained, so a reader that does not know the event must refuse the Session
     * instead of resuming it with a different tool set. The tool set the next request shows is logged separately
     * by the request header.
     */
    'capability/installed': CapabilityInstalledData
  }
}

export {}
