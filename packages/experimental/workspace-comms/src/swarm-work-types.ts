/**
 * Fields of the one set of work items that the swarm page's live view, queue, statistics, and graph read.
 * @module @moonweaveai/orsus-experimental-workspace-comms/swarm-work-types
 */

/** What sort of work an item is. */
export type SwarmWorkKind =
  | 'chat' | 'message' | 'task' | 'project' | 'goal' | 'automation' | 'computer' | 'side-chat' | 'subagent' | 'worker'

/**
 * Where an item stands now. `waiting` waits for the person; `planned`, `scheduled` (waiting for its time) and
 * `paused` are goals, projects, automations and backlog tasks that nothing has run yet.
 */
export type SwarmWorkState = 'running' | 'waiting' | 'queued' | 'planned' | 'scheduled' | 'paused' | 'done' | 'failed' | 'stopped'

/** One invocation of an item: a turn of its Session, a recorded run, or a CLI worker process. */
export interface SwarmWorkRun {
  readonly id: string
  readonly startMs: number
  readonly endMs?: number
  readonly status: 'running' | 'done' | 'failed' | 'stopped'
}

/** One piece of work of one agent. */
export interface SwarmWorkItem {
  /** `session:<id>`, `worker:<runId>`, `task:<id>`, `run:<id>`, `goal:<id>`, `project:<id>`, or `automation:<id>`. */
  readonly id: string
  readonly kind: SwarmWorkKind
  /** Name of the work; empty when the record has no name of its own, so the reader shows the kind. */
  readonly title: string
  /** Agent identity, a harness identity for a CLI worker, {@link SWARM_BUILTIN_AGENT_ID}, or empty when not assigned. */
  readonly agentId: string
  /** Name of the agent; empty for the built-in agent. */
  readonly agentName: string
  readonly state: SwarmWorkState
  readonly updatedAt: number
  readonly sessionId?: string
  /** Item that started this one. */
  readonly parentId?: string
  readonly taskId?: string
  readonly priority?: number
  readonly toolCalls: number
  /** Invocations, oldest first. */
  readonly runs: readonly SwarmWorkRun[]
}

/** Agent identity of Sessions that belong to no configured agent. */
export const SWARM_BUILTIN_AGENT_ID = '__builtin_atlas__'

/** Result of the `querySwarmWork` workspace action. */
export interface SwarmWorkSet {
  readonly spaceId: string
  readonly items: readonly SwarmWorkItem[]
  /** Set when older items were left out. */
  readonly truncated: boolean
  /** Set while older Session logs are still unread; the next query adds them. */
  readonly pending: boolean
  /** How long the reader waits before it asks again while something runs. */
  readonly refreshMs: number
}

/** Result of the `searchSwarmWork` workspace action. */
export interface SwarmWorkSearch {
  /** Items whose name, agent, or recorded trace holds the words. */
  readonly itemIds: readonly string[]
  /** Matching trace nodes and the nodes above them, by item. */
  readonly traces: Readonly<Record<string, SwarmTrace>>
  /** Set when the limit ended the search early; asking for one more page continues it. */
  readonly more: boolean
}

/** What one node below a work item records. */
export type SwarmTraceKind = 'turn' | 'thinking' | 'tool' | 'file' | 'result'

/** One node of an item's recorded trace. */
export interface SwarmTraceNode {
  readonly id: string
  /** Node above it; absent for a node directly below the item. */
  readonly parentId?: string
  readonly kind: SwarmTraceKind
  /** Recorded words: the request, the tool's name, a path. Empty when nothing was recorded. */
  readonly label: string
  readonly detail?: string
  readonly state?: 'running' | 'done' | 'failed' | 'stopped'
  readonly at: number
}

/** Result of the `querySwarmTrace` workspace action. */
export interface SwarmTrace {
  readonly itemId: string
  readonly nodes: readonly SwarmTraceNode[]
  readonly truncated: boolean
}
