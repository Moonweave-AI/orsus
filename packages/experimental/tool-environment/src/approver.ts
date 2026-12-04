/**
 * Finds who approved an `environment` call, from the `approval/asked` and `approval/decided` pair the approval
 * service logs, so audit records name the approving principal instead of this package.
 * @module @moonweaveai/dsh-experimental-tool-environment/approver
 */

import type { EgressPolicyApprover } from '@moonweaveai/dsh-experimental-environment-egress'
import type { SessionEvent } from '@moonweaveai/dsh-session'

/** The decision that unblocked one call. */
export interface CallApproval {
  /** Principal that approved. */
  readonly approver: EgressPolicyApprover
  /** Approval request id, which pairs the audit events. */
  readonly requestId: string
}

/** Tracks asks and allowed decisions of the `environment` tool until the call consumes its approval. */
export class ApprovalLedger {
  private readonly asked = new Map<string, string>()
  private readonly approved = new Map<string, CallApproval>()

  /**
   * Record one approval audit event; other events are ignored.
   * @param event - a Session event.
   */
  observe(event: SessionEvent): void {
    if (event.type === 'approval/asked') {
      if (event.data.callId !== undefined) this.asked.set(event.data.id, event.data.callId)
      return
    }
    if (event.type !== 'approval/decided') return
    const callId = this.asked.get(event.data.id)
    this.asked.delete(event.data.id)
    if (callId === undefined || event.data.outcome !== 'allowed-once') return
    const { by, source } = event.data
    this.approved.set(callId, {
      requestId: event.data.id,
      approver: by === undefined
        ? { kind: 'system', id: `approval:${source ?? 'unknown'}` }
        : { kind: 'human', id: by },
    })
  }

  /**
   * Read the approval of a call.
   * @param callId - tool call id.
   * @returns the approval, or `undefined` when none was logged for the call.
   */
  approvalOf(callId: string): CallApproval | undefined {
    return this.approved.get(callId)
  }

  /**
   * Forget the approval of a finished call.
   * @param callId - tool call id.
   */
  forget(callId: string): void {
    this.approved.delete(callId)
  }

  /** Forget everything. */
  clear(): void {
    this.asked.clear()
    this.approved.clear()
  }
}
