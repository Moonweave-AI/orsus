/**
 * Risk note of a tool approval, derived from the Session's sandbox policy.
 * @module @moonweaveai/cantilune-experimental-human-inbox/risk
 */

import type { InboxRisk, InboxRiskMode } from './types.ts'

/**
 * Describe how much a tool call can change when the approver says yes, from the sandbox mode alone. The note never
 * reads the model's reason or arguments, so an agent cannot lower it with wording.
 * @param mode - sandbox mode the call's Session runs under.
 * @returns the level, mode, and one-sentence note.
 */
export function sandboxRisk(mode: InboxRiskMode): InboxRisk {
  switch (mode) {
    case 'read-only':
      return { level: 'low', sandboxMode: mode, note: 'The Session sandbox is read-only: the call cannot modify files.' }
    case 'workspace-write':
      return { level: 'medium', sandboxMode: mode, note: 'The Session sandbox allows writes inside its workspace only.' }
    case 'danger-full-access':
      return { level: 'high', sandboxMode: mode, note: 'The Session sandbox is off: the call can change anything the Host user can.' }
    default: {
      const unreachable: never = mode
      throw new Error(`unreachable sandbox mode: ${String(unreachable)}`)
    }
  }
}
