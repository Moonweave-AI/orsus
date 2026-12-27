/**
 * What the views of the swarm page read from the one set of work items the Host assembles: the scoped items, their
 * invocations, their counts, and their queue rows.
 */

import { SWARM_BUILTIN_AGENT_ID, type SwarmWorkItem } from './work-types.ts'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type { OrgRunRecord } from './org-swarm-store.ts'
import type { ClusterQueueItem } from './cluster-types.ts'

/**
 * Words for one item: its own name, or the kind of work when the record has none.
 * @param item - one piece of recorded work.
 * @param t - the Swarm translator.
 * @returns the name to show.
 */
export function workName(item: SwarmWorkItem, t: TranslateNS<typeof NS>): string {
  return item.title !== '' ? item.title : t(`work.kind.${item.kind}`)
}

/**
 * Words for the agent of an item.
 * @param item - one piece of recorded work.
 * @param t - the Swarm translator.
 * @returns the agent name to show.
 */
export function workAgentName(item: SwarmWorkItem, t: TranslateNS<typeof NS>): string {
  if (item.agentId === '') return t('unowned')
  return item.agentName !== '' ? item.agentName : t('work.builtinAgent')
}

/** What the pushed state says about one running Session. */
export interface LiveWorkSession {
  readonly sessionId: string
  readonly agentId: string
  readonly state: 'thinking' | 'tool' | 'waiting'
  readonly since: number
}

/**
 * Show running Sessions before the Host's next answer, which first reads their logs.
 * @param items - the Host's set.
 * @param live - running Sessions of the pushed state; undefined while it is unknown.
 * @param titles - names of the Sessions this page knows, by Session id.
 * @returns the set with each running Session in its present state.
 */
export function withLiveSessions(
  items: readonly SwarmWorkItem[], live: readonly LiveWorkSession[] | undefined, titles: Readonly<Record<string, string>>,
): readonly SwarmWorkItem[] {
  if (live === undefined || live.length === 0) return items
  const sessions = new Map(live.map(session => [`session:${session.sessionId}`, session]))
  const stateOf = (session: LiveWorkSession) => session.state === 'waiting' ? 'waiting' : 'running'
  const runOf = (session: LiveWorkSession) => ({ id: `live:${session.since}`, startMs: session.since, status: 'running' as const })
  const known = items.map((item) => {
    const session = sessions.get(item.id)
    if (session === undefined) return item
    sessions.delete(item.id)
    if (item.state === stateOf(session)) return item
    const runs = item.runs.some(run => run.status === 'running') ? item.runs : [...item.runs, runOf(session)]
    return { ...item, state: stateOf(session), runs } as const
  })
  const added = [...sessions].map(([id, session]): SwarmWorkItem => ({
    id, kind: 'chat', title: titles[session.sessionId] ?? '', agentId: session.agentId, agentName: '',
    state: stateOf(session), updatedAt: session.since, sessionId: session.sessionId, toolCalls: 0, runs: [runOf(session)],
  }))
  return [...added, ...known]
}

/** Narrowing of the set to what the page shows. */
export interface WorkScope {
  /** Sessions of other Spaces. */
  readonly foreignSessionIds: ReadonlySet<string>
  /** Agents of the chosen team or group; every agent when absent. */
  readonly agentIds?: ReadonlySet<string> | undefined
  /** Sessions of the chosen chat; items they started belong to it as well. */
  readonly sessionIds?: ReadonlySet<string> | undefined
}

/**
 * Narrow the set to the page's scope.
 * @param items - the Host's set.
 * @param scope - chosen Space, team, or chat.
 * @returns the items every view of the page reads.
 */
export function scopeWork(items: readonly SwarmWorkItem[], scope: WorkScope): readonly SwarmWorkItem[] {
  const own = items.filter(item => item.sessionId === undefined || !scope.foreignSessionIds.has(item.sessionId))
  const byAgent = scope.agentIds === undefined ? own : own.filter(item => scope.agentIds?.has(item.agentId))
  if (scope.sessionIds === undefined) return byAgent
  const inChat = new Set([...scope.sessionIds].map(id => `session:${id}`))
  const parents = new Map(byAgent.map(item => [item.id, item.parentId]))
  const belongs = (id: string, seen: Set<string>): boolean => {
    if (inChat.has(id)) return true
    const parent = parents.get(id)
    if (parent === undefined || seen.has(id)) return false
    seen.add(id)
    return belongs(parent, seen)
  }
  return byAgent.filter(item => belongs(item.id, new Set()))
}

/** Numbers of items by state. */
export interface WorkCounts {
  readonly running: number
  readonly waiting: number
  readonly queued: number
  readonly planned: number
  readonly scheduled: number
  readonly paused: number
  readonly done: number
  readonly failed: number
  readonly stopped: number
}

/**
 * Count items by state.
 * @param items - scoped set.
 * @returns one number per state; they add up to the number of items.
 */
export function workCounts(items: readonly SwarmWorkItem[]): WorkCounts {
  const counts = { running: 0, waiting: 0, queued: 0, planned: 0, scheduled: 0, paused: 0, done: 0, failed: 0, stopped: 0 }
  for (const item of items) counts[item.state] += 1
  return counts
}

/**
 * One invocation record per run of the set, the input of lanes and figures. Result files and tests come from the
 * workspace run of the same Session that the invocation falls into; each result is attached once.
 * @param items - scoped set.
 * @param stored - workspace runs, for their recorded results.
 * @param t - translator.
 * @returns invocations of every item.
 */
export function workRecords(
  items: readonly SwarmWorkItem[], stored: readonly OrgRunRecord[], t: TranslateNS<typeof NS>): readonly OrgRunRecord[] {
  const results = new Set(stored.filter(run => run.result !== undefined))
  return items.flatMap(item => item.runs.toReversed().map((run): OrgRunRecord => {
    const match = [...results].find(entry => `run:${entry.id}` === run.id || (entry.agent === item.agentId
      && ((item.taskId !== undefined && entry.task === item.taskId) || (item.sessionId !== undefined && entry.session === item.sessionId))
      && (entry.startedAt ?? 0) <= (run.endMs ?? Number.MAX_SAFE_INTEGER)
      && run.startMs <= (entry.endedAt ?? Number.MAX_SAFE_INTEGER)))
    if (match !== undefined) results.delete(match)
    return {
      id: `${item.id}#${run.id}`,
      title: workName(item, t),
      agent: item.agentId,
      startedAt: run.startMs,
      status: run.status,
      ...(run.endMs === undefined ? {} : { endedAt: run.endMs }),
      ...(item.sessionId === undefined ? {} : { session: item.sessionId }),
      ...(item.taskId === undefined ? {} : { task: item.taskId }),
      ...(match === undefined ? {} : {
        ...(match.project === undefined ? {} : { project: match.project }),
        ...(match.result === undefined ? {} : { result: match.result }),
      }),
    }
  }))
}

const STAGE: Readonly<Record<SwarmWorkItem['state'], ClusterQueueItem['stage']>> = {
  queued: 'waiting', planned: 'waiting', scheduled: 'waiting', paused: 'waiting', running: 'in_progress', waiting: 'in_progress', done: 'completed', failed: 'completed', stopped: 'completed',
}

/**
 * Add a queue row for every item of the set that no task row stands for, so the queue holds the same work as the rest
 * of the page.
 * @param rows - rows of workspace tasks, which carry the task actions.
 * @param items - scoped set.
 * @param t - translator.
 * @returns task rows first, then the other items.
 */
export function workQueueRows(
  rows: readonly ClusterQueueItem[], items: readonly SwarmWorkItem[], t: TranslateNS<typeof NS>,
): readonly ClusterQueueItem[] {
  const tasks = new Set(rows.map(row => row.id))
  const others = items.filter(item => item.taskId === undefined || !tasks.has(item.taskId)).map((item): ClusterQueueItem => ({
    id: item.id,
    title: workName(item, t),
    stage: STAGE[item.state],
    ...(item.state === 'queued' ? { waitKind: 'queued' as const } : {}),
    waitReason: item.state === 'waiting' ? t('cluster.yourTurn')
      : item.state === 'queued' ? t('cluster.readyToStart')
        : item.state === 'running' || item.state === 'done' ? t(`work.kind.${item.kind}`)
          : t(`work.state.${item.state}`),
    priority: item.priority ?? 0,
    ...(item.agentId === '' ? {} : {
      assigneeId: item.agentId,
      assigneeName: workAgentName(item, t),
      assigneeAvatar: item.agentId === SWARM_BUILTIN_AGENT_ID ? SWARM_BUILTIN_AGENT_ID : item.agentId,
    }),
    ...(item.sessionId === undefined ? {} : { sessionId: item.sessionId }),
    blockedBy: [],
    writableTask: false,
    canReorder: false,
  }))
  return [...rows, ...others]
}
