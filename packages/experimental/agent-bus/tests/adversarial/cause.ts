/** Record a delivered envelope as the cause of a session turn. */

import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SessionSeq, type SessionId } from '@moonweaveai/cantilune-session'
import { memberKey } from '../../src/frame.ts'
import type { AgentBusService, BusEnvelope } from '../../src/types.ts'

/**
 * Observe the turn boundary and the bus user message that a reply will see.
 * @param bus - bus under test.
 * @param session - recipient session.
 * @param envelope - delivered envelope.
 * @param turn - turn number.
 */
export async function cause(bus: AgentBusService, session: SessionId, envelope: BusEnvelope, turn: number): Promise<void> {
  await bus.observe({ id: session }, { type: 'turn/start', seq: SessionSeq(turn * 10), time: turn, data: { turn } })
  await bus.observe({ id: session }, {
    type: 'user/message',
    seq: SessionSeq(turn * 10 + 1),
    time: turn,
    surfaceOp: 'append',
    data: createUserMessage({
      content: [{ type: 'text', text: 'delivered' }],
      source: {
        kind: 'bus_envelope',
        envelopeId: envelope.id,
        threadId: envelope.threadId,
        act: envelope.act,
        sender: memberKey(envelope.from),
      },
    }),
  })
}
