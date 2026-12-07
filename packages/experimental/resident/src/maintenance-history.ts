/** Surface history of the restricted maintenance turns that reuse one Session. */

import { createUserMessage, type MessageSource } from '@moonweaveai/cantilune-llm'
import type { Session } from '@moonweaveai/cantilune-session'

/**
 * Replace every surface node after the system head with one logged marker, so a maintenance turn's request
 * omits earlier maintenance turns. A Session without such nodes is unchanged.
 * @param session - maintenance Session about to start a turn.
 * @param source - message source of the maintenance turn, recorded on the marker.
 */
export function omitPriorMaintenanceTurns(session: Session, source: MessageSource): void {
  const nodes = session.surface.nodes
  const prior = session.hasSystemHead() ? nodes.slice(1) : nodes
  const startSeq = prior[0]
  const endSeq = prior.at(-1)
  if (startSeq !== undefined && endSeq !== undefined) {
    session.append('user/message', createUserMessage({
      source,
      content: [{ type: 'text', text: 'Prior maintenance turns omitted.' }],
    }), { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs: [...prior] })
  }
}
