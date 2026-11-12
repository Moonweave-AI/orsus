/** Host lookup of durable resident Session ownership for authorization. */

import type { SessionId } from '@moonweaveai/dsh-session'
import type { ResidentId } from './types.ts'

/** Read the exact stored resident thread binding. */
export interface ResidentBindingService {
  /**
   * Read the binding independently of the resident's current state or presence.
   * @param session - trusted Session id. Forks and parent Sessions are never followed.
   * @returns the recorded resident id, or undefined when the Session has no thread binding.
   */
  boundResidentId(session: SessionId): ResidentId | undefined
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Durable resident Session ownership for Host authorization. */
    residentBindings: ResidentBindingService
  }
}
