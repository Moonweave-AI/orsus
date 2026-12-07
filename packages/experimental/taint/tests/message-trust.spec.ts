/** Which inputs lower taint, and which are a person's own input that can clear it. */

import { describe, expect, it } from 'vitest'
import { createUserMessage, type MessageSource } from '@moonweaveai/cantilune-llm'
import { messageTrust } from '../src/projection.ts'

const trustOf = (source: object) => messageTrust(createUserMessage({ source: source as MessageSource, content: [{ type: 'text', text: 'x' }] }))

describe('messageTrust', () => {
  it('accepts as verified only an owner entry and a human chat author', () => {
    expect(trustOf({ kind: 'user', ownerEntry: true, rpcId: 'r1' })).toBe('verified')
    expect(trustOf({ kind: 'chat', author: 'human:alice', trust: 'verified' })).toBe('verified')
  })

  it('accepts a space chat or work prompt as verified only with the explicit verified stamp', () => {
    for (const kind of ['space-chat', 'work']) {
      expect(trustOf({ kind, trust: 'verified' })).toBe('verified')
      expect(trustOf({ kind })).toBe('untrusted')
      expect(trustOf({ kind, trust: 'internal' })).toBe('untrusted')
      expect(trustOf({ kind, trust: 'untrusted' })).toBe('untrusted')
    }
  })

  it('takes a chat message written by an agent as untrusted, whatever stamp it carries', () => {
    expect(trustOf({ kind: 'chat', author: 'agent:resident-a', channelId: 'c1', trust: 'internal' })).toBe('untrusted')
    expect(trustOf({ kind: 'chat', author: 'agent:resident-a', channelId: 'c1', trust: 'verified' })).toBe('untrusted')
  })

  it('never lets a scheduled trigger clear taint, and takes a bus envelope as untrusted unless stamped internal', () => {
    expect(trustOf({ kind: 'duty-trigger', source: 'schedule', trust: 'verified' })).toBe('internal')
    expect(trustOf({ kind: 'duty-trigger', source: 'web', trust: 'untrusted' })).toBe('untrusted')
    expect(trustOf({ kind: 'bus_envelope', trust: 'internal' })).toBe('internal')
    expect(trustOf({ kind: 'bus_envelope' })).toBe('untrusted')
    expect(trustOf({ kind: 'bus_envelope', trust: 'untrusted' })).toBe('untrusted')
  })
})
