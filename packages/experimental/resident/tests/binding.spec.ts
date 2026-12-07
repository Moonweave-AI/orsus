/** Parent-chain resolution keeps cap writes exact and refuses incomplete authority. */

import { expect, it, vi } from 'vitest'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import { residentBindingForSession, ResidentSessionAncestry } from '../src/binding.ts'
import { ResidentId } from '../src/types.ts'
import { ResidentToolPolicySeat } from '../src/tool-policy.ts'
import { agentOf } from '../../autonomy/tests/harness.ts'
import type { ToolExecutionToken } from '@moonweaveai/cantilune-tools'
import { ToolCallId } from '@moonweaveai/cantilune-llm'

function linked(id: string, parentSession: SessionId): Session {
  const base = Session.create(SessionId(id))
  return Session.create(base.id, [], { ...base.header, parentSession })
}

it('resolves the nearest bound ancestor and leaves ordinary chains unbound', () => {
  const parent = Session.create(SessionId('parent'))
  const child = linked('child', parent.id)
  const grandchild = linked('grandchild', child.id)
  const sessions = new Map([parent, child, grandchild].map(session => [session.id, session]))
  const bindings = new Map([[parent.id, ResidentId('ada')]])
  const reader = { boundResidentId: (id: SessionId) => bindings.get(id) }
  const get = (id: SessionId) => sessions.get(id)
  expect(residentBindingForSession(reader, grandchild, get)).toEqual({ residentId: 'ada', sessionId: parent.id })
  bindings.set(child.id, ResidentId('bob'))
  expect(residentBindingForSession(reader, grandchild, get)).toEqual({ residentId: 'bob', sessionId: child.id })
  bindings.clear()
  expect(residentBindingForSession(reader, grandchild, get)).toBeUndefined()
  sessions.delete(parent.id)
  expect(() => residentBindingForSession(reader, child, get)).toThrow('unavailable')
})

it('refuses cyclic parent chains', () => {
  const a = linked('a', SessionId('b'))
  const b = linked('b', a.id)
  expect(() => residentBindingForSession({ boundResidentId: () => undefined }, a, () => b)).toThrow('cyclic')
})

it('limits cold header reads and retains no evidence from a rejected chain', async () => {
  const chain = Array.from({ length: 131 }, (_, at) => linked(`chain-${at}`, SessionId(`chain-${at + 1}`)))
  const headers = new Map(chain.map(session => [session.id, session.header]))
  const read = vi.fn(async (id: SessionId) => headers.get(id))
  const authority = new ResidentSessionAncestry(() => undefined, read)
  const child = chain[0]!
  await expect(authority.prepare(child, new AbortController().signal)).rejects.toThrow('traversal limit')
  expect(read).toHaveBeenCalledTimes(128)
  expect(authority.preparedParent(child, chain[1]!.id)).toBeUndefined()
})

it('refuses a descendant body when the policy seat has no parent reader', () => {
  const child = { ...agentOf('child'), session: linked('child', SessionId('missing')) }
  const seat = new ResidentToolPolicySeat({ boundResidentId: () => undefined })
  expect(() => seat.guard({
    agent: child, name: 'read', arguments: {},
    callId: ToolCallId('read'), rootCallId: ToolCallId('read'), token: Symbol('read') as ToolExecutionToken,
    signal: new AbortController().signal,
  }, { name: 'read', description: 'Read', parameters: {},
    execute: async () => undefined, output: { schema: {}, render: () => [] } })).toThrow('unavailable')
})
