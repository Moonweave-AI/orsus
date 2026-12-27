import { describe, expect, it } from 'vitest'
import { newestConversationSession, openConversationSession, type ListedWork } from '../src/client/conversation-session.ts'

const work = (ref: string): ListedWork => ({ projectionValues: { sessionWork: { kind: 'message', ref } } })

/** A client whose sessions are identified by their work ref, as the Host identifies them. */
function client() {
  const listed: Record<string, ListedWork> = {}
  const shown: string[] = []
  const bound: string[] = []
  const sessions = {
    async forWork(request: { kind: string; ref: string }) {
      const existing = Object.keys(listed).find(id => listed[id]?.projectionValues?.sessionWork?.ref === request.ref)
      if (existing !== undefined) return { sessionId: existing, created: false }
      const sessionId = `s${Object.keys(listed).length + 1}`
      listed[sessionId] = work(request.ref)
      return { sessionId, created: true }
    },
    list: { getSnapshot: () => ({ byId: {} }) },
  }
  const uiWorkspace = { openSession: (id: string) => { shown.push(id) } }
  const host = {
    get: (name: string) => name === 'sessions' ? sessions : name === 'uiWorkspace' ? uiWorkspace : undefined,
    listed: () => listed,
    agentOf: () => undefined,
    bind: async (sessionId: string) => { bound.push(sessionId) },
    closePanel: () => {},
  }
  return { host, shown, bound }
}

const request = { conversation: 'c1', agent: 'scout', self: 'ana', title: 'Release' }

describe('the work session of a conversation', () => {
  it('is continued when asked again, and replaced only on request', async () => {
    const { host, shown, bound } = client()
    await openConversationSession(host, request)
    await openConversationSession(host, request)
    await openConversationSession(host, { ...request, fresh: true })
    await openConversationSession(host, request)
    expect(shown).toEqual(['s1', 's1', 's2', 's2'])
    expect(bound).toEqual(['s1', 's2'])
  })

  it('is not shared with another agent or person', async () => {
    const { host, shown } = client()
    await openConversationSession(host, request)
    await openConversationSession(host, { ...request, agent: 'ledger' })
    await openConversationSession(host, { ...request, self: 'bo' })
    expect(shown).toEqual(['s1', 's2', 's3'])
  })

  it('reads a work identity the opener prefixed with the Space, and ignores one of another shape', () => {
    const listed = {
      a: work(JSON.stringify(['space', JSON.stringify(['c1', 'scout', 'ana', 2])])),
      b: work('not json'),
    }
    expect(newestConversationSession(listed, request)).toBe(2)
  })
})
