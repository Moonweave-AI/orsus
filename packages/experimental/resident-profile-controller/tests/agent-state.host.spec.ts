import { expect, it, vi } from 'vitest'
import { AgentStates, BUILTIN_AGENT_STATE_ID } from '../src/agent-state.ts'

function boot(
  events: Record<string, (payload: never, extra?: never) => void>, running: { id: string; status: string }[],
  bound: Record<string, string> = {}, starters: Record<string, string> = {},
) {
  const members = ['ada', 'bo'].map(principalId => ({ principalId, status: 'active', role: principalId === 'ada' ? 'owner' : 'member' }))
  const resident = { id: 'sage', charter: { personaPage: { spaceId: 'space' } } }
  const services: Record<string, unknown> = {
    spaceRoot: { starterOfSession: (id: string) => starters[id] },
    agents: { list: () => running.map(agent => ({ ...agent, session: { id: agent.id, header: { id: agent.id } } })) },
  }
  const states = new AgentStates({
    on: (name: string, listener: never) => { events[name] = listener },
    inject: () => {},
    effect: () => {},
    get: (name: string) => services[name],
    logger: { debug: () => {} },
    residents: { list: () => [resident], onChange: () => () => {} },
    residentBindings: { boundResidentId: (id: string) => bound[id] },
    spaceRegistry: {
      snapshot: () => ({ pages: [], runs: [] }),
      hasLeftSpace: () => false,
      getAccountScope: () => ({ mode: 'unrestricted' }),
      isLocalOwnerPrincipal: () => false,
      getPrincipal: () => undefined,
      listMembers: () => members,
    },
  } as never, { quietRunLimitMs: 1000, failedShownMs: 1000, shownTextChars: 12 }, () => 'active', () => true)
  states.start()
  return states
}

it('reads an agent as idle once nothing runs, and drops a run that stays quiet past the limit', () => {
  vi.useFakeTimers()
  try {
    const running: { id: string; status: string }[] = []
    const events: Record<string, (payload: never) => void> = {}
    const states = boot(events, running)
    const state = (id: string) => states.list('space', 'owner').find(view => view.agentId === id)?.state
    expect(state('sage')).toBe('idle')
    running.push({ id: 'session', status: 'running' })
    events['agent/status']?.({ agent: { id: 'session' }, status: 'running' } as never)
    const busy = states.list('space', 'owner').filter(view => view.state === 'thinking')
    expect(busy).toHaveLength(1)
    vi.advanceTimersByTime(2000)
    expect(state(BUILTIN_AGENT_STATE_ID)).toBe('idle')
    expect(state('sage')).toBe('idle')
  }
  finally { vi.useRealTimers() }
})

it('gives a member of another Space no agent of this one', () => {
  const states = boot({}, [{ id: 'session', status: 'running' }])
  expect(states.list('space', 'owner').map(view => view.agentId)).toContain('sage')
  // Only the built-in assistant remains, which belongs to no Space and names no Session.
  expect(states.list('elsewhere', 'stranger').map(view => view.agentId)).toEqual([BUILTIN_AGENT_STATE_ID])
  expect(states.list('elsewhere', 'stranger')[0]).not.toHaveProperty('sessionId')
})

it('shows the step, tool and newest text of a running Session, and only to the people who may see them', () => {
  const events: Record<string, (payload: never, extra?: never) => void> = {}
  const running = [{ id: 'plain', status: 'running' }, { id: 'agents', status: 'running' }]
  const states = boot(events, running, { agents: 'sage' }, { plain: 'bo', agents: 'bo' })
  const emit = (session: string, type: string, data: unknown) => {
    events['session/event']?.({ id: session, header: { id: session } } as never, { type, data } as never)
  }
  events['agent/status']?.({ agent: { id: 'plain' }, status: 'running' } as never)
  events['agent/status']?.({ agent: { id: 'agents' }, status: 'running' } as never)
  const before = states.revision
  for (const session of ['plain', 'agents']) {
    emit(session, 'step/start', { turn: 1, step: 2 })
    emit(session, 'assistant/message', { message: { content: [{ type: 'text', text: 'Reading  the\nledger now' }] } })
    emit(session, 'tool/call', { callId: 'c', name: 'read_file' })
  }
  expect(states.revision).toBe(before + 6)

  const theirs = states.snapshot('space', 'bo')
  expect(theirs.sessions.map(session => [session.sessionId, session.agentId, session.tool, session.step, session.text])).toEqual([
    ['plain', BUILTIN_AGENT_STATE_ID, 'read_file', 2, 'Reading the '],
    ['agents', 'sage', 'read_file', 2, 'Reading the '],
  ])
  // Another member sees that the agent works, and neither the plain Session nor any words.
  const other = states.snapshot('space', 'ada')
  expect(other.sessions.map(session => [session.sessionId, session.tool, session.text]))
    .toEqual([['agents', 'read_file', undefined]])
  expect(JSON.stringify(other)).not.toContain('plain')
  expect(JSON.stringify(other)).not.toContain('Reading')
})
