/**
 * Mission DAG layout (`Map` tab) and Queue projection helpers (`Queue` tab)
 * shared by `cluster-model.ts`.
 */

import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type { HarnessFleetState } from './harness-fleet-store.ts'
import type { OrgSnapshot, OrgTaskRecord } from './org-swarm-store.ts'
import type { SwarmViewModel } from './swarm-data.ts'
import type {
  ClusterAgentItem,
  ClusterQueueItem,
} from './cluster-types.ts'

/**
 * Strip directory prefixes from a file or scope path.
 * @param path - Raw path string.
 * @returns Trailing segment, or undefined when empty.
 */
export function basenameOf(path: string | undefined): string | undefined {
  if (path === undefined) return undefined
  const clean = path.trim().replace(/[/\\]+$/u, '')
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  return idx >= 0 ? clean.slice(idx + 1) : (clean || undefined)
}

/** Height reserved for one step on the map, in map pixels: its title line, and what it shows below. */

function agentOfTask(
  task: SwarmViewModel['tasks'][number], model: SwarmViewModel, allAgents: readonly ClusterAgentItem[],
): ClusterAgentItem | undefined {
  const names = (agent: SwarmViewModel['agents'][number]): boolean => agent.name === task.ownerName
    || agent.displayName === task.ownerName || agent.residentId === task.ownerName
  const owner = model.agents.find(agent => agent.assignedTasks.some(own => own.id === task.id))
    ?? (task.ownerName === undefined ? undefined : model.agents.find(agent => agent.otherTeam !== true && names(agent)))
  return owner === undefined ? undefined : allAgents.find(agent => agent.id === owner.id)
}

/**
 * Derive ordered queue rows with drag eligibility, priority, assignee, and explicit wait reason.
 * @param model - Unified swarm model.
 * @param org - Live workspace snapshot.
 * @param allAgents - Projected cluster agents.
 * @param fleet - Harness Fleet snapshot.
 * @param queueOrder - User-dragged waiting task order.
 * @param sessionScoped - Whether the page is scoped to one Swarm session.
 * @param readOnly - Whether the viewer lacks mutation permission.
 * @param t - Translator bound to `agent-team`.
 * @returns Sorted {@link ClusterQueueItem} list.
 */
export function buildQueueItems(
  model: SwarmViewModel,
  org: OrgSnapshot,
  allAgents: readonly ClusterAgentItem[],
  fleet: HarnessFleetState,
  queueOrder: readonly string[],
  sessionScoped: boolean,
  readOnly: boolean,
  t: TranslateNS<typeof NS>,
): readonly ClusterQueueItem[] {
  const orderIndex = new Map(queueOrder.map((id, i) => [id, i]))
  const agentByResident = new Map(allAgents.flatMap(a => a.residentId === undefined ? [] : [[a.residentId, a] as const]))
  const projectById = new Map((org.projects ?? []).map(p => [p.id, p]))
  const items: ClusterQueueItem[] = []

  if (sessionScoped) {
    for (const tk of model.tasks) {
      const ag = agentOfTask(tk, model, allAgents)
      const stage: ClusterQueueItem['stage'] = tk.status === 'completed'
        ? 'completed'
        : tk.status === 'in_progress'
          ? 'in_progress'
          : 'waiting'
      const waitKind: ClusterQueueItem['waitKind'] = !tk.ready && tk.blockedBy.length > 0
        ? 'blocked'
        : tk.writeScopeWarnings.length > 0
          ? 'overlap'
          : ag === undefined
            ? 'unassigned'
            : 'queued'
      const waitReason = waitKind === 'blocked'
        ? t('cluster.blockedBy', { ids: tk.blockedBy.map(id => model.tasks.find(task => task.id === id)?.subject ?? t('work.kind.task')).join(', ') })
        : waitKind === 'overlap'
          ? tk.writeScopeWarnings[0] ?? t('overlap.conflict')
          : waitKind === 'unassigned'
            ? t('unowned')
            : t('cluster.readyToStart')
      items.push({
        id: tk.id,
        taskKey: tk.id,
        title: tk.subject,
        stage,
        ...(stage === 'waiting' ? { waitKind } : {}),
        waitReason,
        priority: 3,
        ...(ag === undefined ? {} : { assigneeId: ag.residentId ?? ag.id, assigneeName: ag.name, assigneeAvatar: ag.avatarSeed }),
        blockedBy: tk.ready ? [] : tk.blockedBy,
        writableTask: false,
        canReorder: false,
      })
    }
  } else {
    const activeProjectIds = new Set((org.projects ?? []).filter(p => p.status === 'active').map(p => p.id))
    const doneTaskIds = new Set((org.tasks ?? []).filter(tk => tk.status === 'done').map(tk => tk.id))
    const taskTitle = new Map((org.tasks ?? []).map(task => [task.id, task.title]))
    const toRow = (tk: OrgTaskRecord): ClusterQueueItem | undefined => {
      if (tk.trashed === true || tk.archived === true || tk.status === 'canceled') return undefined
      if (tk.project !== undefined && activeProjectIds.size > 0 && !activeProjectIds.has(tk.project)) return undefined
      const assignedAgent = tk.assignee === null || tk.assignee === undefined ? undefined : agentByResident.get(tk.assignee)
      const isHumanTask = tk.assignee !== null && tk.assignee !== undefined && assignedAgent === undefined
      if (isHumanTask) return undefined
      const stage: ClusterQueueItem['stage'] = tk.status === 'done'
        ? 'completed'
        : tk.status === 'progress' || tk.status === 'review'
          ? 'in_progress'
          : 'waiting'
      const openBlockers = (tk.blockedBy ?? []).filter(id => !doneTaskIds.has(id))
      const asksHere = assignedAgent?.prompt !== undefined && assignedAgent.taskId === tk.id
      const busy = !asksHere && (assignedAgent?.state === 'working' || assignedAgent?.state === 'waiting')
      const waitKind: ClusterQueueItem['waitKind'] = asksHere
        ? 'approval'
        : (tk.blocked === true || openBlockers.length > 0) && openBlockers.length > 0
          ? 'blocked'
          : assignedAgent?.paused === true || assignedAgent?.frozen === true
            ? 'paused'
            : assignedAgent === undefined
              ? 'unassigned'
              : 'queued'
      const waitReason = asksHere
        ? `${t('cluster.yourTurn')}: ${assignedAgent.prompt.title}`
        : waitKind === 'blocked'
          ? t('cluster.blockedBy', { ids: openBlockers.map(id => taskTitle.get(id) ?? t('work.kind.task')).join(', ') })
          : waitKind === 'paused'
            ? t('cluster.pausedState')
            : waitKind === 'unassigned'
              ? t('unowned')
              : busy ? t(assignedAgent.state === 'waiting' ? 'cluster.agentWaits' : 'cluster.agentBusy', { name: assignedAgent.name }) : t('cluster.readyToStart')
      return {
        id: tk.id,
        taskKey: tk.id,
        title: tk.title,
        stage,
        ...(stage === 'waiting' ? { waitKind } : {}),
        waitReason,
        priority: tk.prio ?? 3,
        ...(assignedAgent === undefined ? {} : {
          assigneeId: assignedAgent.residentId,
          assigneeName: assignedAgent.name,
          assigneeAvatar: assignedAgent.avatarSeed,
        }),
        ...(tk.project !== undefined ? { projectName: projectById.get(tk.project)?.name ?? t('work.kind.project') } : {}),
        blockedBy: openBlockers,
        ...(tk.queueRank === undefined ? {} : { queueRank: tk.queueRank }),
        writableTask: !readOnly,
        canReorder: !readOnly && stage === 'waiting',
      }
    }
    for (const tk of org.tasks ?? []) {
      const built = toRow(tk)
      if (built !== undefined) items.push(built)
    }
  }

  for (const run of fleet.runs) {
    if (run.status === 'cancelled' || run.status === 'failed') continue
    items.push({
      id: `fleet:${run.runId}`,
      taskKey: run.harnessId,
      title: run.label || run.harnessId,
      stage: run.status === 'completed' ? 'completed' : run.status === 'running' ? 'in_progress' : 'waiting',
      waitKind: run.status === 'paused' ? 'paused' : 'queued',
      waitReason: run.status === 'paused' ? t('cluster.pausedState') : run.status === 'queued' ? t('cluster.readyToStart') : '',
      priority: run.priority === 'high' ? 2 : run.priority === 'low' ? 4 : 3,
      blockedBy: [],
      writableTask: false,
      canReorder: false,
    })
  }

  return items.toSorted((a, b) => {
    const idxA = orderIndex.get(a.id)
    const idxB = orderIndex.get(b.id)
    if (idxA !== undefined && idxB !== undefined) return idxA - idxB
    if (idxA !== undefined) return -1
    if (idxB !== undefined) return 1
    // A task placed by hand keeps its place; new tasks stand above them until someone places them.
    if (a.queueRank !== b.queueRank) {
      if (a.queueRank === undefined) return -1
      if (b.queueRank === undefined) return 1
      return a.queueRank - b.queueRank
    }
    const prioA = a.priority === 0 ? 5 : a.priority
    const prioB = b.priority === 0 ? 5 : b.priority
    return prioA - prioB || a.id.localeCompare(b.id)
  })
}
