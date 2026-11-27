/** Assignee choices cover every agent the Space accepts, and mark those that cannot execute a task. */
import { describe, expect, it } from 'vitest'
import { directoryAssignee, recordAssignees } from '../src/client/assignees.ts'
import { taskAssigneeCandidates } from '../src/client/SpaceWorkTaskForm.tsx'
import type { SpaceScreen } from '../src/client/store-types.ts'

const scout = { id: 'scout', name: 'Scout', pageId: 'persona-scout', status: 'active' as const }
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

  it('keeps former holders readable and marks every directory agent as unable to execute', () => {
    const { agents, former: holders } = recordAssignees(snapshot)
    expect(holders.map(item => item.name)).toEqual([paused.name, former.name])
    expect([...agents, ...holders].every(item => 'runnable' in item && !item.runnable)).toBe(true)
    expect(directoryAssignee(snapshot, former.id)?.name).toBe(former.name)
    expect(directoryAssignee(snapshot, 'person')).toBeUndefined()
    expect(directoryAssignee(null, scout.id)).toBeUndefined()
  })
})
