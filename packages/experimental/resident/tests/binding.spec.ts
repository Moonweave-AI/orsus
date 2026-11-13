/** Parent-chain resolution keeps cap writes exact and refuses incomplete authority. */

import { expect, it } from 'vitest'
import { Session, SessionId } from '@moonweaveai/dsh-session'
import { residentBindingForSession } from '../src/binding.ts'
import { ResidentId } from '../src/types.ts'
import { ResidentToolPolicySeat } from '../src/tool-policy.ts'
import { agentOf } from '../../autonomy/tests/harness.ts'
import type { ToolExecutionToken } from '@moonweaveai/dsh-tools'
import { ToolCallId } from '@moonweaveai/dsh-llm'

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
