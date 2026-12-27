/** Which log records end the permissions given "for this session". */
import { describe, expect, it } from 'vitest'
import { endsSessionGrants } from '../src/grants.ts'
import type { SessionEvent } from '../src/types.ts'

const said = (kind: string, surfaceOp = 'append', author?: string): SessionEvent => ({
  type: 'user/message', surfaceOp, data: { source: { kind, ...author === undefined ? {} : { author } } },
}) as never

describe('endsSessionGrants', () => {
  it.each(['webhook', 'duty-trigger', 'schedule', 'work', 'bus_envelope'])('ends them for a %s message', (kind) => {
    expect(endsSessionGrants(said(kind))).toBe(true)
  })

  it('ends them for an agent message in a chat and for a recorded new job', () => {
    expect(endsSessionGrants(said('chat', 'append', 'agent:scout'))).toBe(true)
    expect(endsSessionGrants({ type: 'session/grants-ended', data: {} } as never)).toBe(true)
  })

  it('keeps them in a conversation a person continues', () => {
    expect(endsSessionGrants(said('human'))).toBe(false)
    expect(endsSessionGrants(said('chat', 'append', 'human:ada'))).toBe(false)
    expect(endsSessionGrants(said('webhook', 'replace'))).toBe(false)
  })
})
