/** Assignee facts for agents that have no Space agent record. @module */

import type { AgentRecord } from '@moonweaveai/orsus-api-space-controller/types'
import type { SpaceDirectoryAgent } from '@moonweaveai/orsus-space/types'
import type { SpaceCommentAuthor } from './SpaceComments.tsx'
import type { SpaceScreen } from './store.ts'

type Snapshot = NonNullable<SpaceScreen['snapshot']>

/**
 * Find an assignee that comes from the Space's agent directory.
 * @param snapshot - current authorized Space snapshot, or null while none is loaded.
 * @param id - stored assignee id.
 * @returns the directory agent, or undefined for a person, a Space agent record, or no assignee.
 */
export function directoryAssignee(snapshot: Snapshot | null, id: string | null | undefined): SpaceDirectoryAgent | undefined {
  return snapshot?.directoryAgents?.find(agent => agent.id === id)
}

/** Copy explaining why a directory agent cannot start a run now. */
export type RunRefusalKey = 'run.directoryAgent.paused' | 'run.directoryAgent.archived' | 'run.directoryAgent.unavailable'

/**
 * Explain why a person cannot start a run for a directory agent.
 * @param agent - directory agent as the Host listed it.
 * @returns the copy key, or undefined when a run can start.
 */
export function directoryRunRefusal(agent: SpaceDirectoryAgent): RunRefusalKey | undefined {
  if (agent.runnable === true) return undefined
  return agent.status === 'paused' ? 'run.directoryAgent.paused'
    : agent.status === 'archived' ? 'run.directoryAgent.archived' : 'run.directoryAgent.unavailable'
}

/** One assignee choice of a record table. */
export interface RecordAssigneeChoice {
  readonly id: string
  readonly name: string
  readonly avatar: AgentRecord['avatar']
  /** Present for an agent that can hold a record and cannot execute it now. */
  readonly runRefusal?: RunRefusalKey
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
  const choice = (agent: SpaceDirectoryAgent): RecordAssigneeChoice => {
    const runRefusal = directoryRunRefusal(agent)
    return { id: agent.id, name: agent.name, avatar: { kind: 'monogram' },
      ...(runRefusal === undefined ? {} : { runRefusal }) }
  }
  return {
    agents: [
      ...(snapshot?.agents ?? []).filter(agent => agent.status === 'active' && agent.mayOwnTasks),
      ...directory.filter(agent => agent.status === 'active').map(choice),
    ],
    former: directory.filter(agent => agent.status !== 'active').map(choice),
  }
}

/**
 * List the agents that can sign a comment, so a message by an agent carries its name. These entries only label
 * messages; they add no mention choice.
 * @param snapshot - current authorized Space snapshot.
 * @param avatars - loaded avatar image addresses by blob id.
 * @returns Space agents, listed directory agents, and the other directory agents the Host named as comment authors.
 */
export function commentAgentAuthors(snapshot: Snapshot, avatars: SpaceScreen['avatars']): SpaceCommentAuthor[] {
  return [
    ...snapshot.agents.map(agent => ({ id: agent.id, name: agent.name, avatar: agent.avatar,
      src: agent.avatar.kind === 'image' ? avatars[agent.avatar.blobId] : undefined })),
    ...[...snapshot.directoryAgents ?? [], ...snapshot.commentAuthors ?? []].map(({ id, name }) => ({ id, name })),
  ]
}
