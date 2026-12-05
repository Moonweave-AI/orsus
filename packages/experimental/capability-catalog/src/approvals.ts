/**
 * Records which `capability_request` calls a person or policy approved, from the approval audit events.
 * @module @moonweaveai/dsh-experimental-capability-catalog/approvals
 */

import type { SessionEvent } from '@moonweaveai/dsh-session'
import type { InstallApproval, InstallPlan } from './install-types.ts'

/** Pairs `approval/asked` with `approval/decided` and keeps allowed decisions until their call consumes them. */
export class ApprovalLedger {
  readonly #asked = new Map<string, string>()
  readonly #approved = new Map<string, InstallApproval>()
  readonly #plans = new Map<string, InstallPlan>()

  /**
   * Record one Session event; events other than approval audit events are ignored.
   * @param event - a Session event.
   */
  observe(event: SessionEvent): void {
    if (event.type === 'approval/asked') {
      if (event.data.callId !== undefined) this.#asked.set(event.data.id, event.data.callId)
      return
    }
    if (event.type !== 'approval/decided') return
    const callId = this.#asked.get(event.data.id)
    this.#asked.delete(event.data.id)
    if (callId === undefined || event.data.outcome !== 'allowed-once') return
    const { by, source } = event.data
    this.#approved.set(callId, {
      requestId: event.data.id,
      approver: by === undefined ? { kind: 'system', id: `approval:${source ?? 'unknown'}` } : { kind: 'human', id: by },
    })
  }

  /**
   * Read the approval of a call.
   * @param callId - tool call id.
   * @returns the approval, or `undefined` when none was allowed for the call.
   */
  approvalOf(callId: string): InstallApproval | undefined {
    return this.#approved.get(callId)
  }

  /**
   * Keep the plan a call's approval prompt showed, so the install checks the content against what was approved.
   * @param callId - tool call id.
   * @param plan - the plan that was shown.
   */
  pin(callId: string, plan: InstallPlan): void {
    this.#plans.set(callId, plan)
  }

  /**
   * Read the plan pinned for a call.
   * @param callId - tool call id.
   * @returns the plan, or `undefined` when the call was never prompted.
   */
  planOf(callId: string): InstallPlan | undefined {
    return this.#plans.get(callId)
  }

  /**
   * Drop what is kept for a call.
   * @param callId - tool call id.
   */
  forget(callId: string): void {
    this.#approved.delete(callId)
    this.#plans.delete(callId)
  }

  /** Drop everything. */
  clear(): void {
    this.#asked.clear()
    this.#approved.clear()
    this.#plans.clear()
  }
}
