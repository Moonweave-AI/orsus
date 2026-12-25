import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@moonweaveai/orsus-api-workspace-controller/client'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { CONVERSATION_HASH, newSessionHash, opensNewSession, parseSessionRoute, sessionHash } from '../src/client/session-route.ts'

describe('Conversation fragments', () => {
  it('reads back every fragment it writes, including ids that need escaping', () => {
    const id = SessionId('a/b c#1')
    expect(parseSessionRoute(sessionHash(id))).toEqual({ kind: 'session', id })
    expect(parseSessionRoute(newSessionHash('w 1' as WorkspaceId))).toEqual({ kind: 'new', workspaceId: 'w 1' })
    expect(parseSessionRoute(CONVERSATION_HASH)).toEqual({ kind: 'conversation' })
  })

  it.each([
    ['#/Session/Open/s1?from=inbox', { kind: 'session', id: 's1' }],
    ['#/session/open', { kind: 'conversation' }],
    ['#/session/open/', { kind: 'conversation' }],
    ['#/session/other/s1', { kind: 'conversation' }],
    ['#/session/empty', { kind: 'new', workspaceId: '' }],
    ['#/session/open/%E0%A4', { kind: 'session', id: '%E0%A4' }],
    ['#/home', undefined],
    ['#session/open/s1', undefined],
    ['', undefined],
  ])('reads %s', (hash, route) => {
    expect(parseSessionRoute(hash)).toEqual(route)
  })

  it.each([
    ['#/session/empty/w1', true, true],
    ['#/session/open/s1', false, false],
    ['#/session', true, false],
    ['#/session', false, true],
    ['#/home', true, false],
    [undefined, false, true],
  ])('tells whether a page that opened on %s with an earlier Session %s leads to a new one', (hash, restores, expected) => {
    expect(opensNewSession(hash, restores)).toBe(expected)
  })

  it('does not hide an unexpected decoding failure', () => {
    vi.stubGlobal('decodeURIComponent', () => { throw new RangeError('unexpected') })
    try {
      expect(() => parseSessionRoute('#/session/open/s1')).toThrow('unexpected')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

it('reads a new-Session address without a Workspace id', () => {
  expect(parseSessionRoute('#/session/empty')).toEqual({ kind: 'new', workspaceId: '' })
})
