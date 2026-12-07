/**
 * Hook through which another plugin follows a resident's charter for the lifetime of the resident's Agent thread.
 * @module @moonweaveai/cantilune-experimental-resident/src/charter-attachment
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { Charter, ResidentId, ResidentView } from './types.ts'

/** What a `resident/charter-attach` listener receives for one Agent thread of a resident. */
export interface ResidentCharterAttachment {
  /** Host context that emits `domain/changed` for charter amendments. */
  readonly ctx: Context
  /** Agent that runs the resident's thread. */
  readonly agent: Agent
  /** Resident that owns the Agent. */
  readonly residentId: ResidentId
  /** Reads the resident's current charter; throws when the resident no longer exists. */
  readonly charter: () => Charter
  /** Reads a resident row, for example to detect archiving. */
  readonly resident: (id: ResidentId) => ResidentView | undefined
  /** Whether the attachment is still wanted; false once the thread detached or the registry closed. */
  readonly attached: () => boolean
  /**
   * Declares that this listener applies the charter section it owns. Resident fails the thread start when the
   * charter carries an `environment` section and no listener claimed it.
   */
  readonly claim: () => void
  /**
   * Registers cleanup that runs when the thread detaches. Cleanup must not throw.
   * @param dispose - stops following the charter.
   */
  readonly onDispose: (dispose: () => void) => void
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * A resident Agent thread starts. Listeners apply the charter sections they own and may follow later amendments.
     * A rejected listener fails the thread start.
     * @mode serial
     * @param attachment - Agent, resident, and charter readers of the thread.
     */
    'resident/charter-attach'(attachment: ResidentCharterAttachment): undefined | Promise<undefined>
  }
}
