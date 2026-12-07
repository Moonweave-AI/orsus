/**
 * Position of each in-flight tool call in its Session log, so a claim cites the event that produced it.
 * @module @moonweaveai/cantilune-experimental-evidence/call-seqs
 */

import type { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import type { Session, SessionEvent } from '@moonweaveai/cantilune-session'
import type { ToolRunContext } from '@moonweaveai/cantilune-tools'
import { EvidenceError } from './errors.ts'

/**
 * The `tool/call` event position of each model-requested call that has not yet produced its `tool/result`.
 * Positions come only from events delivered as the current event, so no event history is read.
 */
export class CallSeqs {
  private readonly open = new WeakMap<Session, Map<ToolCallId, number>>()

  /**
   * Feed one committed Session event; register this as the `session/event` listener.
   * @param session - the Session whose log grew.
   * @param event - the appended event.
   */
  observe(session: Session, event: SessionEvent): void {
    if (event.type === 'tool/call') {
      const calls = this.open.get(session) ?? new Map<ToolCallId, number>()
      calls.set(event.data.callId, event.seq)
      this.open.set(session, calls)
    } else if (event.type === 'tool/result') {
      this.open.get(session)?.delete(event.data.message.toolCallId)
    }
  }

  /**
   * Find the event that carries a call.
   * @param session - the calling Session.
   * @param exec - the execution; its `rootCallId` is the model-requested call that owns it.
   * @returns the sequence number of the call's `tool/call` event.
   * @throws EvidenceError `EVIDENCE_TOOL_NO_SOURCE_EVENT` when no `tool/call` event was observed for the call.
   */
  seqOf(session: Session, exec: ToolRunContext): number {
    const seq = this.open.get(session)?.get(exec.rootCallId)
    if (seq === undefined) {
      throw new EvidenceError('No logged tool call carries this request, so the claim has no source event to cite.', 'EVIDENCE_TOOL_NO_SOURCE_EVENT')
    }
    return seq
  }
}
