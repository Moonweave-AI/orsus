/** Trust stamps that registered sources put on envelopes. */

import { describe, expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/cantilune-session'
import { setup } from './harness.ts'

describe('agent bus envelope trust', () => {
  it('stamps the first source that knows the sending Session, and nothing without a sending Session or a source', async () => {
    const harness = await setup()
    const thread = await harness.bus.openThread(harness.agentA, { topic: 'trust', participants: [harness.agentB], budgetRef: 'budget' })
    const send = (origin?: SessionId) => harness.bus.send(harness.agentA, { to: harness.agentB, act: 'inform', content: 'hello', threadId: thread.id }, origin)
    expect((await send(SessionId('s1'))).envelope?.trust).toBeUndefined()
    const dropUnknown = harness.bus.registerTrustSource(() => undefined)
    const dropKnown = harness.bus.registerTrustSource(session => session === 'tainted' ? 'untrusted' : 'internal')
    expect((await send(SessionId('tainted'))).envelope?.trust).toBe('untrusted')
    expect((await send(SessionId('clean'))).envelope?.trust).toBe('internal')
    expect((await send()).envelope?.trust).toBeUndefined()
    dropKnown()
    dropKnown()
    expect((await send(SessionId('clean'))).envelope?.trust).toBeUndefined()
    dropUnknown()
  })
})
