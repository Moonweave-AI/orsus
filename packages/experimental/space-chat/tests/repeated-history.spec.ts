import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import { describe, expect, it } from 'vitest'
import { withoutRepeatedHistory } from '../src/deliveries.ts'

const frame = (...history: string[]): UserMessage => createUserMessage({
  content: [{ type: 'text', text: ['[CHAT MESSAGE]', '<room_blackboard>', ...history, '</room_blackboard>', 'content_json: "go"'].join('\n') }],
  source: { kind: 'chat', messageId: 'm', channelId: 'c', author: 'human:a' },
})
const text = (message: UserMessage | undefined): string => (
  message?.content.map(block => block.type === 'text' ? block.text : '').join('') ?? ''
)

describe('room history in later deliveries', () => {
  it('quotes only what the thread does not hold yet and keeps the message id', () => {
    const next = frame('[Human: A] one', '[Agent: B] two', '[Human: A] three')
    const [trimmed] = withoutRepeatedHistory([frame('[Human: A] one', '[Agent: B] two')], [next])

    expect(trimmed?.id).toBe(next.id)
    expect(text(trimmed)).not.toContain('one')
    expect(text(trimmed)).not.toContain('two')
    expect(text(trimmed)).toContain('(Earlier room messages are above in this conversation.)\n[Human: A] three\n</room_blackboard>')
    expect(text(trimmed)).toContain('content_json: "go"')
  })

  it('quotes history again once the thread no longer holds it and does not repeat within one step', () => {
    const [first, second] = withoutRepeatedHistory([], [frame('[Human: A] one'), frame('[Human: A] one')])
    expect(text(first)).toContain('[Human: A] one')
    expect(text(second)).not.toContain('[Human: A] one')
  })
})
