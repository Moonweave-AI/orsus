/**
 * Finds who approved an `environment` call, from the `approval/asked` and `approval/decided` pair the approval
 * service logs, so audit records name the approving principal instead of this package.
 * @module @moonweaveai/cantilune-experimental-tool-environment/approver
 */

import type { EgressPolicyApprover } from '@moonweaveai/cantilune-experimental-environment-egress'
import type { Session, SessionEvent } from '@moonweaveai/cantilune-session'
import type { ToolRunContext } from '@moonweaveai/cantilune-tools'

type CallId = ToolRunContext['callId']
type RequestId = Extract<SessionEvent, { type: 'approval/asked' }>['data']['id']

/** The decision that unblocked one call. */
export interface CallApproval {
  /** Principal that approved. */
  readonly approver: EgressPolicyApprover
  /** Approval request id, which pairs the audit events. */
  readonly requestId: RequestId
}

interface SessionApprovals {
  readonly asked: Map<RequestId, CallId>
  readonly approved: Map<CallId, CallApproval>
}

/** Tracks asks and allowed decisions of the `environment` tool until the call consumes its approval. */
export class ApprovalLedger {
  private sessions = new WeakMap<Session, SessionApprovals>()

  /** @param toolName - the tool whose approval this ledger records. */
  constructor(private readonly toolName: string) {}

  /**
   * Record one approval audit event; other events are ignored.
   * @param session - the exact Session that owns the call.
   * @param event - a Session event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (event.type === 'approval/asked') {
      if (event.data.toolName !== this.toolName || event.data.callId === undefined) return
      let state = this.sessions.get(session)
      if (state === undefined) {
        state = { asked: new Map(), approved: new Map() }
        this.sessions.set(session, state)
      }
      state.asked.set(event.data.id, event.data.callId)
      return
    }
    if (event.type !== 'approval/decided') return
    const state = this.sessions.get(session)
    if (state === undefined) return
    const callId = state.asked.get(event.data.id)
    state.asked.delete(event.data.id)
    if (callId === undefined || event.data.outcome !== 'allowed-once') return
    const { by, source } = event.data
    state.approved.set(callId, {
      requestId: event.data.id,
      approver: by === undefined
        ? { kind: 'system', id: `approval:${source ?? 'unknown'}` }
        : { kind: 'human', id: by },
    })
  }

  /**
   * Read the approval of a call.
   * @param session - the exact Session that owns the call.
   * @param callId - tool call id.
   * @returns the approval, or `undefined` when none was logged for the call.
   */
  approvalOf(session: Session, callId: CallId): CallApproval | undefined {
    return this.sessions.get(session)?.approved.get(callId)
  }

  /**
   * Forget the approval of a finished call.
   * @param session - the exact Session that owns the call.
   * @param callId - tool call id.
   */
  forget(session: Session, callId: CallId): void {
    this.sessions.get(session)?.approved.delete(callId)
  }

  /** Forget everything. */
  clear(): void {
    this.sessions = new WeakMap()
  }
}
