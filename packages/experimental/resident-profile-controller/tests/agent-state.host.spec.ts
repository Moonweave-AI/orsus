import { expect, it, vi } from 'vitest'
import { AgentStates, BUILTIN_AGENT_STATE_ID } from '../src/agent-state.ts'

function boot(events: Record<string, (payload: never, extra?: never) => void>, running: { id: string; status: string }[]) {
  const resident = { id: 'sage', charter: { personaPage: { spaceId: 'space' } } }
  const services: Record<string, unknown> = {
    agents: { list: () => running.map(agent => ({ ...agent, session: { id: agent.id, header: { id: agent.id } } })) },
  }
  const states = new AgentStates({
    on: (name: string, listener: never) => { events[name] = listener },
    inject: () => {},
    effect: () => {},
    get: (name: string) => services[name],
    logger: { debug: () => {} },
    residents: { list: () => [resident], onChange: () => () => {} },
    residentBindings: { boundResidentId: () => undefined },
    spaceRegistry: { snapshot: () => ({ pages: [], runs: [] }) },
  } as never, { quietRunLimitMs: 1000, failedShownMs: 1000 }, () => 'active', () => true)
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
