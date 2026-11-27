/** Assignee facts for agents that have no Space agent record. @module */

import type { AgentRecord } from '@moonweaveai/dsh-api-space-controller/types'
import type { SpaceDirectoryAgent } from '@moonweaveai/dsh-space/types'
import type { SpaceScreen } from './store.ts'

type Snapshot = NonNullable<SpaceScreen['snapshot']>

/**
 * Find an assignee that comes from the Space's agent directory. It can hold a task; the Host refuses to run it.
 * @param snapshot - current authorized Space snapshot, or null while none is loaded.
 * @param id - stored assignee id.
 * @returns the directory agent, or undefined for a person, a Space agent record, or no assignee.
 */
export function directoryAssignee(snapshot: Snapshot | null, id: string | null | undefined): SpaceDirectoryAgent | undefined {
  return snapshot?.directoryAgents?.find(agent => agent.id === id)
}

/** One assignee choice of a record table. */
export interface RecordAssigneeChoice {
  readonly id: string
  readonly name: string
  readonly avatar: AgentRecord['avatar']
  /** False for an agent that can hold a record and cannot execute it. */
  readonly runnable?: false
}

/**
 * List the assignee choices of a record table: every active agent that may take the record, and the names of directory
 * agents that no longer accept assignments but may still hold one.
 * @param snapshot - current authorized Space snapshot, or null while none is loaded.
 * @returns selectable agents and former holders.
 */
export function recordAssignees(snapshot: Snapshot | null): {
  readonly agents: readonly RecordAssigneeChoice[]
  readonly former: readonly RecordAssigneeChoice[]
} {
  const directory = snapshot?.directoryAgents ?? []
  return {
    agents: [
      ...(snapshot?.agents ?? []).filter(agent => agent.status === 'active' && agent.mayOwnTasks),
      ...directory.filter(agent => agent.status === 'active')
        .map(agent => ({ id: agent.id, name: agent.name, avatar: { kind: 'monogram' as const }, runnable: false as const })),
    ],
    former: directory.filter(agent => agent.status !== 'active')
      .map(agent => ({ id: agent.id, name: agent.name, avatar: { kind: 'monogram' as const }, runnable: false as const })),
  }
}
