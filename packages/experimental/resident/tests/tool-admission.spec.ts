/** The seat's admission bookkeeping refuses whatever it cannot attribute to a live, open grant of a bound Session. */

import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import type { ToolDefinition, ToolExecution } from '@moonweaveai/cantilune-tools'
import { ResidentId } from '../src/types.ts'
import { ResidentToolPolicySeat, type ResidentAdmissionRestrictions } from '../src/tool-policy.ts'

const ada = ResidentId('res-ada')
const bound = SessionId('run-session')

function agentOf(id: SessionId): Agent {
  return { id, session: Session.create(id) } as Agent
}

const tool: ToolDefinition = {
  name: 'space_write', description: 'Save a task page', parameters: {},
  output: { schema: { type: 'string' }, render: () => [] },
  execute: () => Promise.resolve('saved'),
}

function seat(state: { isolated?: boolean; frozen?: boolean } = {}) {
  const policy = new ResidentToolPolicySeat(
    { boundResidentId: id => id === bound ? ada : undefined }, () => undefined,
    () => state.frozen === true, () => state.isolated !== false)
  const release = policy.activate()
  return { policy, release, state }
}

const permissive: ResidentAdmissionRestrictions = { recheck: () => undefined, permits: () => true }

describe('resident tool admissions', () => {
  it('accepts no admission before the body check is installed or after it is removed', () => {
    const { policy, release } = seat()
    const admission = { sessionId: bound, residentId: ada, plugin: 'task-owner',
      tools: [{ definition: tool, effect: 'write' as const }], open: () => true }
    policy.admit(admission)
    release()
    expect(() => policy.admit(admission)).toThrow('Resident tool policy is unavailable.')
    // Removing the body check also forgets the admissions made under it.
    expect(policy.admitted(agentOf(bound), tool)).toBeUndefined()
  })

  it('describes and rechecks an admission only for the bound Session, definition, and an open grant', () => {
    const { policy, state } = seat()
    let open = true
    const withdraw = policy.admit({ sessionId: bound, residentId: ada, plugin: 'task-owner',
      tools: [{ definition: tool, effect: 'write' }], open: () => open })
    policy.register(() => undefined, permissive)
    const owner = agentOf(bound)
    const stranger = agentOf(SessionId('unbound'))

    expect(policy.admitted(owner, tool)).toMatchObject({ plugin: 'task-owner', effect: 'write' })
    expect(policy.admitted(owner, { ...tool })).toBeUndefined()
    expect(policy.admitted(stranger, tool)).toBeUndefined()
    expect(policy.recheck(owner, tool)).toBeUndefined()
    expect(policy.recheck(stranger, tool)).toBe('The task run that provided this tool no longer grants it.')
    state.isolated = false
    expect(policy.recheck(owner, tool)).toBe('Resident read isolation is unavailable.')
    state.isolated = true
    open = false
    expect(policy.recheck(owner, tool)).toBe('The task run that provided this tool no longer grants it.')
    state.frozen = true
    expect(policy.recheck(owner, tool)).toBe('Resident admissions are frozen.')
    state.frozen = false
    open = true
    const call = { agent: owner, name: tool.name, arguments: {} } as ToolExecution
    expect(policy.guard(call, tool)).toBeUndefined()
    open = false
    expect(policy.guard(call, tool)).toBe('The task run that provided this tool no longer grants it.')
    open = true
    withdraw()
    expect(policy.recheck(owner, tool)).toBe('The task run that provided this tool no longer grants it.')
  })

  it('rechecks with the delegate that is registered, and refuses without its restrictions', () => {
    const { policy } = seat()
    policy.admit({ sessionId: bound, residentId: ada, plugin: 'task-owner',
      tools: [{ definition: tool, effect: 'write' }], open: () => true })
    const unregister = policy.register(() => undefined)
    expect(policy.recheck(agentOf(bound), tool)).toBe('Resident tool policy is unavailable.')
    unregister()
    policy.register(() => undefined, { ...permissive, recheck: () => 'reduced' })
    expect(policy.recheck(agentOf(bound), tool)).toBe('reduced')
  })

  it('permits nothing without a delegate that states its standing limits, or while frozen', () => {
    const { policy, state } = seat()
    expect(policy.permits(ada, 'read')).toBe(false)
    const unregister = policy.register(() => undefined)
    expect(policy.permits(ada, 'read')).toBe(false)
    unregister()
    policy.register(() => undefined, permissive)
    expect(policy.permits(ada, 'write')).toBe(true)
    state.frozen = true
    expect(policy.permits(ada, 'write')).toBe(false)
  })
})
