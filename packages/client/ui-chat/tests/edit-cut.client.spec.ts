import { describe, expect, it } from 'vitest'
import type { SessionEventLikeEntry } from '@moonweaveai/orsus-api-session-controller/client'
import { cutBeforeMessage } from '../src/client/chat/edit-cut.ts'

const log = (...types: string[]): SessionEventLikeEntry[] => types.map((type, seq) => (
  { type: 'event', event: { type, seq, time: seq, data: {}, ...type === 'user/message' ? { surfaceOp: 'append' } : {} } } as never
))

describe('cutBeforeMessage', () => {
  it('cuts after the previous Turn, leaving out the events that open the edited one', () => {
    const entries = log('turn/start', 'user/message', 'turn/end', 'session/title', 'agent/inbox/spliced', 'turn/start', 'user/message')
    expect(cutBeforeMessage(entries, 6)).toBe(3)
  })

  it('cuts before the first Turn for the first message', () => {
    expect(cutBeforeMessage(log('session/start', 'turn/start', 'user/message'), 2)).toBe(0)
  })

  it('reports that nothing precedes a message at the start of the log', () => {
    expect(cutBeforeMessage(log('user/message'), 0)).toBeUndefined()
  })
})
