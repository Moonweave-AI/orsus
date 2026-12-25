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
  ClusterInlinePrompt,
  ClusterMapEdge,
  ClusterMapNode,
  ClusterMissionGroup,
  ClusterQueueItem,
} from './cluster-types.ts'
import { missionTasks } from './cluster-work.ts'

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
function nodeHeight(entry: {
  readonly prompt?: ClusterInlinePrompt
  readonly body?: string
  readonly files?: readonly string[]
  readonly addedLines?: number
  readonly deletedLines?: number
}): number {
  return 66
    + (entry.prompt === undefined ? 0 : 190)
    + (entry.body === undefined || entry.prompt !== undefined ? 0 : 46)
    + (entry.files === undefined || entry.files.length === 0 ? 0 : 32)
    + (entry.addedLines === undefined && entry.deletedLines === undefined ? 0 : 24)
}

function stateText(state: ClusterMapNode['state'], t: TranslateNS<typeof NS>): string {
  switch (state) {
    case 'done': return t('cluster.completed')
    case 'waiting': return t('cluster.yourTurn')
    case 'running': return t('cluster.working')
    case 'started': return t('cluster.started')
    case 'error': return t('cluster.error')
    case 'pending':
    case 'root': return t('cluster.pending')
  }
}

/** The agent of a team task: the one the model lists it under, else the agent of the open team with the recorded name. */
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
 * Build left-to-right topological nodes and edges for the selected mission on the `Map` tab.
 * @param mission - Selected mission group.
 * @param allAgents - Projected cluster agents.
 * @param model - Unified swarm model.
 * @param org - Live workspace snapshot.
 * @param t - Translator bound to `agent-team`.
 * @returns Unplaced cards of the mission and the dependencies between them.
 */
export function buildMissionGraph(
  mission: ClusterMissionGroup | undefined,
  allAgents: readonly ClusterAgentItem[],
  model: SwarmViewModel,
  org: OrgSnapshot,
  t: TranslateNS<typeof NS>,
): { readonly mapNodes: readonly ClusterMapNode[]; readonly mapEdges: readonly ClusterMapEdge[] } {
  if (mission === undefined) return { mapNodes: [], mapEdges: [] }
  const nodes: ClusterMapNode[] = []
  const edges: ClusterMapEdge[] = []
  const rootId = `root:${mission.id}`

  const stepEntries: {
    readonly id: string
    readonly title: string
    readonly subtitle: string
    readonly body?: string
    readonly state: ClusterMapNode['state']
    readonly agent?: ClusterAgentItem
    readonly person?: { readonly id: string; readonly name: string }
    readonly deps: readonly string[]
    readonly prompt?: ClusterInlinePrompt
    readonly addedLines?: number
    readonly deletedLines?: number
    readonly files?: readonly string[]
  }[] = []

  const wave = model.waves.find(entry => entry.id === mission.waveId)
  const waveTaskIds = new Set<string>(wave?.taskIds ?? [])
  // A running wave may not have listed its tasks yet; a finished one has only those it lists.
  const listsAll = waveTaskIds.size === 0 && (wave === undefined || wave.status === 'running')
  const waveTasks = mission.teamTasks === true
    ? model.tasks
    : mission.waveId === undefined
      ? []
      : model.tasks.filter(tk => listsAll || waveTaskIds.has(tk.id))
  const projectTasks = mission.projectId === undefined ? [] : missionTasks(org, mission.projectId)
  if (waveTasks.length > 0) {
    for (const tk of waveTasks) {
      const ag = agentOfTask(tk, model, allAgents)
      const st: ClusterMapNode['state'] = tk.status === 'completed'
        ? 'done'
        : tk.status === 'in_progress'
          ? (ag?.prompt !== undefined ? 'waiting' : 'running')
          : 'pending'
      stepEntries.push({
        id: `tk:${tk.id}`,
        title: tk.subject,
        subtitle: stateText(st, t),
        ...(tk.description !== '' ? { body: tk.description } : {}),
        state: st,
        ...(ag === undefined ? {} : { agent: ag }),
        deps: tk.blockedBy.map(b => `tk:${b}`),
        ...(st === 'waiting' && ag?.prompt !== undefined ? { prompt: ag.prompt } : {}),
        ...(tk.writeScopes.length > 0 ? { files: tk.writeScopes.slice(0, 2).map(s => basenameOf(s) ?? s) } : {}),
      })
    }
  } else if (projectTasks.length > 0) {
    for (const tk of projectTasks) {
      const ag = tk.assignee === null || tk.assignee === undefined ? undefined : allAgents.find(a => a.residentId === tk.assignee)
      const person = ag !== undefined || tk.assignee === null || tk.assignee === undefined
        ? undefined
        : org.people.find(p => p.id === tk.assignee)
      const run = (org.runs ?? []).filter(r => r.task === tk.id).toSorted((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
      const asks = ag?.prompt !== undefined && (ag.taskId === tk.id)
      const st: ClusterMapNode['state'] = tk.status === 'done'
        ? 'done'
        : asks
          ? 'waiting'
          : run?.status === 'running'
            ? 'running'
            : run?.status === 'failed'
              ? 'error'
              : tk.status === 'progress' || tk.status === 'review'
                ? 'started'
                : 'pending'
      const files = run?.result?.files ?? []
      const added = files.reduce((sum, file) => sum + (file.added ?? 0), 0)
      const deleted = files.reduce((sum, file) => sum + (file.deleted ?? 0), 0)
      stepEntries.push({
        id: `tk:${tk.id}`,
        title: tk.title,
        subtitle: stateText(st, t),
        state: st,
        ...(ag === undefined ? {} : { agent: ag }),
        ...(person === undefined ? {} : { person: { id: person.id, name: person.name } }),
        deps: (tk.blockedBy ?? []).map(b => `tk:${b}`),
        ...(asks ? { prompt: ag.prompt } : {}),
        ...(added > 0 ? { addedLines: added } : {}),
        ...(deleted > 0 ? { deletedLines: deleted } : {}),
        ...(files.length > 0 ? { files: files.slice(0, 2).map(file => basenameOf(file.path) ?? file.path) } : {}),
      })
    }
  } else {
    for (const ag of mission.agents) {
      let prevStepId: string | undefined
      const runFiles = (org.runs ?? []).find(r => r.id === ag.runId)?.result?.files ?? []
      const added = runFiles.reduce((s, f) => s + (f.added ?? 0), 0)
      const deleted = runFiles.reduce((s, f) => s + (f.deleted ?? 0), 0)
      const fileTags = runFiles.slice(0, 2).map(f => basenameOf(f.path) ?? f.path)
      const agSteps = ag.steps.length > 0
        ? ag.steps
        : [{ id: `ag:${ag.id}`, label: ag.subtitle, state: ag.state === 'waiting' ? 'waiting' as const : 'running' as const }]
      agSteps.slice(0, 4).forEach((st, idx) => {
        const id = `${ag.id}:${st.id}`
        const nodeState: ClusterMapNode['state'] = st.state === 'done'
          ? 'done'
          : st.state === 'waiting'
            ? 'waiting'
            : st.state === 'error'
              ? 'error'
              : st.state === 'running'
                ? 'running'
                : 'pending'
        const isLastDone = nodeState === 'done' && idx === agSteps.filter(x => x.state === 'done').length - 1
        stepEntries.push({
          id,
          title: st.label,
          subtitle: st.meta ?? stateText(nodeState, t),
          state: nodeState,
          agent: ag,
          deps: prevStepId === undefined ? [] : [prevStepId],
          ...(nodeState === 'waiting' && ag.prompt !== undefined ? { prompt: ag.prompt } : {}),
          ...(isLastDone && added > 0 ? { addedLines: added } : {}),
          ...(isLastDone && deleted > 0 ? { deletedLines: deleted } : {}),
          ...(isLastDone && fileTags.length > 0 ? { files: fileTags } : {}),
        })
        prevStepId = id
      })
    }
  }

  const byId = new Map(stepEntries.map(e => [e.id, e]))

  const owner = org.people.find(p => p.kind === 'human' && p.id === mission.ownerId)

  nodes.push({
    id: rootId,
    kind: 'mission',
    column: 0,
    row: 0,
    x: 0,
    y: 0,
    height: 128,
    title: mission.goalText,
    subtitle: t('cluster.missionLabel'),
    state: 'root',
    ...(owner === undefined ? {} : { actorKind: 'human', actorName: owner.name, avatarSeed: owner.id }),
    ...(mission.leadSessionId === undefined ? {} : { leadSessionId: mission.leadSessionId }),
  })

  for (const entry of stepEntries) {
    nodes.push({
      id: entry.id,
      kind: 'step',
      column: 1,
      row: 0,
      x: 0,
      y: 0,
      height: nodeHeight(entry),
      title: entry.title,
      subtitle: entry.subtitle,
      ...(entry.body === undefined ? {} : { body: entry.body }),
      state: entry.state,
      ...(entry.person === undefined ? {} : { avatarSeed: entry.person.id, actorKind: 'human', actorName: entry.person.name }),
      ...(entry.agent === undefined ? {} : {
        agentId: entry.agent.id,
        avatarSeed: entry.agent.avatarSeed,
        actorKind: 'agent',
        actorName: entry.agent.name,
        ...(entry.agent.sessionId === undefined ? {} : { sessionId: entry.agent.sessionId }),
        ...(entry.agent.leadSessionId === undefined ? {} : { leadSessionId: entry.agent.leadSessionId }),
      }),
      ...(entry.addedLines === undefined ? {} : { addedLines: entry.addedLines }),
      ...(entry.deletedLines === undefined ? {} : { deletedLines: entry.deletedLines }),
      ...(entry.prompt === undefined ? {} : { prompt: entry.prompt }),
      ...(entry.files === undefined ? {} : { files: entry.files }),
    })
    const validDeps = entry.deps.filter(d => byId.has(d))
    for (const src of validDeps.length > 0 ? validDeps : [rootId]) edges.push({ id: `${src}->${entry.id}`, fromId: src, toId: entry.id })
  }

  return { mapNodes: nodes, mapEdges: edges }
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
        ? t('cluster.blockedBy', { ids: tk.blockedBy.join(', ') })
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
          ? t('cluster.blockedBy', { ids: openBlockers.join(', ') })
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
        ...(tk.project !== undefined ? { projectName: projectById.get(tk.project)?.name ?? tk.project } : {}),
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
    if (run.status !== 'queued') continue
    items.push({
      id: `fleet:${run.runId}`,
      taskKey: run.harnessId,
      title: run.label || run.prompt,
      stage: 'waiting',
      waitKind: 'queued',
      waitReason: t('cluster.readyToStart'),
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
