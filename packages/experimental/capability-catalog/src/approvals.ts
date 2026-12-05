/**
 * Records which `capability_request` calls a person approved, from the approval audit events of their own Session.
 * @module @moonweaveai/dsh-experimental-capability-catalog/approvals
 */

import type { SessionEvent, SessionId } from '@moonweaveai/dsh-session'
import type { InstallApproval, InstallPlan } from './install-types.ts'
import { REQUEST_TOOL_NAME } from './tools.ts'

interface Asked {
  readonly key: string
  readonly sessionId: SessionId
}

function callKey(sessionId: SessionId, callId: string): string {
  return `${sessionId}\0${callId}`
}

/**
 * Pairs `approval/asked` with `approval/decided` for `capability_request` calls and keeps a decision until its call
 * consumes it. Entries are scoped to the Session and call id, and are freed when the call ends, the turn ends, or the
 * ledger is cleared.
 *
 * Only a decision that no policy produced counts. A decision whose origin is a stored allowance, the agent's autonomy
 * level, or the Session approval policy is not recorded, so the install fails closed with
 * `CAPABILITY_APPROVAL_REQUIRED`. A decision that reports no origin comes from an interactive answerer that does not
 * say who decided; one that reports `inbox` names the deciding person.
 */
export class ApprovalLedger {
  readonly #asked = new Map<string, Asked>()
  readonly #approved = new Map<string, InstallApproval>()
  readonly #plans = new Map<string, InstallPlan>()
  readonly #releases = new Map<string, () => void>()

  /**
   * Record one Session event; events other than the approval audit pair of `capability_request` and `turn/end` are ignored.
   * @param sessionId - Session that logged the event.
   * @param event - the Session event.
   */
  observe(sessionId: SessionId, event: SessionEvent): void {
    if (event.type === 'approval/asked') {
      if (event.data.toolName === REQUEST_TOOL_NAME && event.data.callId !== undefined) {
        this.#asked.set(event.data.id, { key: callKey(sessionId, event.data.callId), sessionId })
      }
      return
    }
    if (event.type === 'turn/end') {
      this.#dropSession(sessionId)
      return
    }
    if (event.type !== 'approval/decided') return
    const asked = this.#asked.get(event.data.id)
    this.#asked.delete(event.data.id)
    if (asked === undefined || asked.sessionId !== sessionId || event.data.outcome !== 'allowed-once') return
    const { by, source } = event.data
    if (source !== undefined && source !== 'inbox') return
    this.#approved.set(asked.key, {
      requestId: event.data.id,
      approver: by === undefined ? { kind: 'system', id: 'approval:unknown' } : { kind: 'human', id: by },
    })
  }

  /**
   * Read the approval of a call.
   * @param sessionId - Session that owns the call.
   * @param callId - tool call id.
   * @returns the approval, or `undefined` when none was allowed for the call.
   */
  approvalOf(sessionId: SessionId, callId: string): InstallApproval | undefined {
    return this.#approved.get(callKey(sessionId, callId))
  }

  /**
   * Keep the plan a call's approval prompt showed, so the install checks the content against what was approved.
   * @param sessionId - Session that owns the call.
   * @param callId - tool call id.
   * @param plan - the plan that was shown.
   * @param release - clears the call's fresh-approval mark; the ledger calls it when it forgets the call.
   */
  pin(sessionId: SessionId, callId: string, plan: InstallPlan, release?: () => void): void {
    const key = callKey(sessionId, callId)
    this.#releases.get(key)?.()
    this.#plans.set(key, plan)
    if (release === undefined) this.#releases.delete(key)
    else this.#releases.set(key, release)
  }

  /**
   * Read the plan pinned for a call.
   * @param sessionId - Session that owns the call.
   * @param callId - tool call id.
   * @returns the plan, or `undefined` when the call was never prompted.
   */
  planOf(sessionId: SessionId, callId: string): InstallPlan | undefined {
    return this.#plans.get(callKey(sessionId, callId))
  }

  /**
   * Drop what is kept for a call and clear its fresh-approval mark.
   * @param sessionId - Session that owns the call.
   * @param callId - tool call id.
   */
  forget(sessionId: SessionId, callId: string): void {
    this.#forgetKey(callKey(sessionId, callId))
  }

  /** Drop everything and clear every fresh-approval mark. */
  clear(): void {
    for (const key of [...this.#releases.keys(), ...this.#plans.keys(), ...this.#approved.keys()]) this.#forgetKey(key)
    this.#asked.clear()
  }

  #forgetKey(key: string): void {
    this.#releases.get(key)?.()
    this.#releases.delete(key)
    this.#approved.delete(key)
    this.#plans.delete(key)
  }

  #dropSession(sessionId: SessionId): void {
    for (const [id, asked] of this.#asked) if (asked.sessionId === sessionId) this.#asked.delete(id)
    const prefix = `${sessionId}\0`
    for (const key of [...this.#releases.keys(), ...this.#plans.keys(), ...this.#approved.keys()]) {
      if (key.startsWith(prefix)) this.#forgetKey(key)
    }
  }
}
