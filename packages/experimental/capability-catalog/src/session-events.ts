/**
 * Session event declaration of the capability install.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/session-events
 */

import type { CapabilityInstalledData } from './install-types.ts'

declare module '@moonweaveai/cantilune-session/types' {
  interface SessionEventMap {
    /**
     * A capability was installed for this Agent after an approval. Ignorable: the record is an audit entry and no
     * model request reads it, so a reader that does not know the type skips it. The tool set the next request
     * shows is logged separately by the request header and the tool-addition developer message. Nothing replays the
     * record on resume: the Agent's composition overlay lives in memory, so a resumed Session has the tool again only
     * after a new approved `capability_request`, which verifies the package's content pin once more.
     */
    'capability/installed': CapabilityInstalledData
  }
}

export {}
