/** Assignee choices cover every agent the Space accepts, and explain why one cannot execute a task. */
import { describe, expect, it } from 'vitest'
import { commentAgentAuthors, directoryAssignee, directoryRunRefusal, recordAssignees } from '../src/client/assignees.ts'
import { taskAssigneeCandidates } from '../src/client/SpaceWorkTaskForm.tsx'
import type { SpaceScreen } from '../src/client/store-types.ts'

const scout = { id: 'scout', name: 'Scout', pageId: 'persona-scout', status: 'active' as const, runnable: true }
const paused = { id: 'sleeper', name: 'Sleeper', pageId: 'persona-sleeper', status: 'paused' as const }
const former = { id: 'retired', name: 'Retired', pageId: 'persona-retired', status: 'archived' as const }
const snapshot = {
  agents: [], members: [], principals: [], taskMeta: [],
  pages: [{ id: 'task', assigneeAgentId: former.id }],
  directoryAgents: [scout, paused, former],
} as object as NonNullable<SpaceScreen['snapshot']>

describe('directory agent assignees', () => {
  it('offers only active directory agents for a new assignment', () => {
    expect(taskAssigneeCandidates(snapshot).map(item => [item.id, item.kind, item.name]))
      .toEqual([[scout.id, 'ai', scout.name]])
    expect(recordAssignees(snapshot).agents.map(item => item.id)).toEqual([scout.id])
  })

  it('keeps former holders readable and refuses a run only for agents that cannot execute one', () => {
    const { agents, former: holders } = recordAssignees(snapshot)
    expect(holders.map(item => [item.name, 'runRefusal' in item ? item.runRefusal : undefined]))
      .toEqual([[paused.name, 'run.directoryAgent.paused'], [former.name, 'run.directoryAgent.archived']])
    expect(agents[0]).not.toHaveProperty('runRefusal')
    expect(directoryRunRefusal({ ...scout, runnable: false })).toBe('run.directoryAgent.unavailable')
    expect(directoryAssignee(snapshot, former.id)?.name).toBe(former.name)
    expect(directoryAssignee(snapshot, 'person')).toBeUndefined()
    expect(directoryAssignee(null, scout.id)).toBeUndefined()
  })
})

describe('without a loaded Space', () => {
  it('offers no task assignee from an absent directory', () => {
    const { directoryAgents, ...absent } = snapshot
    expect(directoryAgents).toBeDefined()
    expect(taskAssigneeCandidates(absent)).toEqual([])
  })

  it('offers nobody while no snapshot or directory is available', () => {
    expect(recordAssignees(null)).toEqual({ agents: [], former: [] })
  })
})

describe('agents that sign comments', () => {
  it('names Space agents, listed directory agents and the comment authors the Host names', () => {
    const picture = { kind: 'image' as const, blobId: 'face' }
    const mono = { kind: 'monogram' as const }
    const agents = [{ id: 'builder', name: 'Builder', avatar: picture }, { id: 'clerk', name: 'Clerk', avatar: mono }]
    const signed = { ...snapshot, agents, directoryAgents: [scout], commentAuthors: [{ id: 'rover', name: 'Rover' }] } as
      object as NonNullable<SpaceScreen['snapshot']>
    expect(commentAgentAuthors(signed, { face: 'blob:face' })).toEqual([
      { id: 'builder', name: 'Builder', avatar: picture, src: 'blob:face' },
      { id: 'clerk', name: 'Clerk', avatar: mono, src: undefined },
      { id: scout.id, name: scout.name }, { id: 'rover', name: 'Rover' },
    ])
    const { directoryAgents: _directoryAgents, ...bare } = snapshot
    expect(commentAgentAuthors(bare, {})).toEqual([])
  })
})
