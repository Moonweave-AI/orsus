/**
 * Delivery of a decider's note to the agent that wrote the decided item.
 * @module @moonweaveai/dsh-experimental-human-inbox/decision-note
 */

import { createUserMessage } from '@moonweaveai/dsh-llm'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import type { HumanInboxItem, InboxItemId } from './types.ts'

declare module '@moonweaveai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * A human's note on a decided inbox item, injected into the resident that wrote the item.
     * The inbox writes every field; readers keep an unknown kind.
     * @persistenceAttribution
     */
    inbox_decision: {
      readonly kind: 'inbox_decision'
      readonly itemId: InboxItemId
      readonly verdict: 'approved' | 'rejected'
    }
  }
}

/** Topic of the resident thread that receives decision notes. */
export const DECISION_NOTE_TOPIC = TopicKey('inbox-decisions')

/**
 * Inject the decider's note into the author's decision thread as a logged user message. The message is
 * queued for the next step and does not wake an idle agent. The note travels as JSON string data, so its text
 * cannot pass for an instruction frame.
 * @param residents - resident registry that opens the author's thread.
 * @param item - the decided item. An item whose author is human gets no delivery; any state but `approved` reads as `rejected`.
 * @param note - the decider's note.
 * @returns after the message is queued.
 */
export async function deliverDecisionNote(
  residents: Pick<ResidentService, 'openThread'>, item: HumanInboxItem, note: string,
): Promise<void> {
  if (item.from.kind !== 'agent') return
  const verdict = item.state === 'approved' ? 'approved' : 'rejected'
  const agent = await residents.openThread(item.from.resident, DECISION_NOTE_TOPIC)
  agent.inject(createUserMessage({
    content: [{
      type: 'text',
      text: JSON.stringify({
        kind: 'inbox_decision_note', item: item.id, title: item.title, verdict, note,
      }),
    }],
    source: { kind: 'inbox_decision', itemId: item.id, verdict },
  }))
}
