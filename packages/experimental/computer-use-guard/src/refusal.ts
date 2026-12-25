/**
 * Ends the Agent's turn when a person refuses a computer action, so the model
 * takes no further step on a task the person stopped.
 * @module @moonweaveai/orsus-experimental-computer-use-guard/refusal
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import type { ApprovalRequestId } from '@moonweaveai/orsus-user-approval'
import type {} from '@moonweaveai/orsus-user-approval/types'

/** `turn/end` hook reason recorded for a turn ended by a refused computer action. */
export const COMPUTER_ACTION_REFUSED = 'computer-use-guard/refused'

/**
 * Tools that act on a computer: the computer-use `cua` tool and the browser tools.
 * @param toolName - model-facing tool name recorded on the approval request.
 * @returns whether refusing the tool stops the Agent's computer task.
 */
export function isComputerTool(toolName: string): boolean {
  return toolName === 'cua' || toolName.startsWith('browser_') || toolName.startsWith('stagehand_')
}

interface OpenRefusals {
  /** Approvals of computer actions awaiting a decision, by request id. */
  readonly asked: Map<ApprovalRequestId, string | undefined>
  /** Call ids of refused computer actions; `undefined` when the ask named no call. */
  readonly refused: Set<string | undefined>
}

/**
 * Cancel the running turn once a refused computer call records its result. A
 * rejection by the `never` approval policy is not a person's refusal and leaves
 * the turn running.
 * @param ctx - Host Cordis context.
 * @returns disposer that removes the listeners.
 */
export function registerRefusalStop(ctx: Context): () => void {
  const open = new Map<SessionId, OpenRefusals>()
  const refusalsOf = (session: Session): OpenRefusals => {
    let entry = open.get(session.id)
    if (entry === undefined) {
      entry = { asked: new Map(), refused: new Set() }
      open.set(session.id, entry)
    }
    return entry
  }
  const stop = (session: Session): void => {
    open.delete(session.id)
    ctx.get('agents')?.get(session.id)?.cancel({ kind: 'hook', reason: COMPUTER_ACTION_REFUSED }, { keepInbox: true })
  }

  const disposeEvents = ctx.on('session/event', (session, event) => {
    switch (event.type) {
      case 'approval/asked':
        if (isComputerTool(event.data.toolName)) refusalsOf(session).asked.set(event.data.id, event.data.callId)
        break
      case 'approval/decided': {
        const entry = open.get(session.id)
        if (entry === undefined || !entry.asked.has(event.data.id)) break
        if (event.data.outcome === 'rejected' && event.data.source !== 'policy') {
          entry.refused.add(entry.asked.get(event.data.id))
        }
        entry.asked.delete(event.data.id)
        break
      }
      case 'tool/result':
        if (open.get(session.id)?.refused.has(event.data.message.toolCallId) === true) stop(session)
        break
      case 'step/end':
        // A refused call without a result event of its own, such as a PTC sub-call, ends the turn with its step.
        if ((open.get(session.id)?.refused.size ?? 0) > 0) stop(session)
        break
      case 'turn/end':
        open.delete(session.id)
        break
      default:
        break
    }
  })
  const disposeCleanup = ctx.on('session/disposed', (session) => {
    open.delete(session.id)
  })

  return () => {
    disposeEvents()
    disposeCleanup()
    open.clear()
  }
}
