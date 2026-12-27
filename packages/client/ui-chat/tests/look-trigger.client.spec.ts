/** The chat says why an agent that works on its own looked, never the record written for the model. */
import { describe, expect, it } from 'vitest'
import { lookReason, turnTriggerDetails } from '../src/client/chat/turn-trigger.ts'
import type { ContextMessageNode } from '../src/client/contract/snapshot.ts'

function node(first: string, source = 'heartbeat'): ContextMessageNode {
  const payload = JSON.stringify([{ type: 'text', text: `${first}\nAgenda:` }])
  return {
    source: { kind: 'duty-trigger', source }, content: [{ type: 'text', text: `[DUTY TRIGGER]\npayload_json: ${payload}` }],
  } as never
}

describe('the look of an agent', () => {
  it('names the reason in plain words, also for a record that begins with a bracketed line', () => {
    expect(lookReason(node('Look because a task changed, 2026-12-03T10:00:00.000Z.'))).toBe('message.look.task')
    expect(lookReason(node('[HEARTBEAT TICK 2026-12-03T10:00:00.000Z]'))).toBe('message.look.schedule')
    expect(turnTriggerDetails(node('Scheduled look, x.')).title).toBe('message.trigger.look')
    expect(lookReason(node('Scheduled look, x.', 'webhook'))).toBeNull()
  })
})
