/**
 * Pure projection layer deriving Live missions/lanes, Finished-today cards, the figures,
 * and Queue items from Session projections, Workspace entities, Resident roster/activity, and Fleet runs.
 */

import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type { HarnessFleetState } from './harness-fleet-store.ts'
import type { OrgInboxRecord, OrgRunRecord, OrgSnapshot } from './org-swarm-store.ts'
import type { SwarmAgentNode, SwarmViewModel } from './swarm-data.ts'
import {
  buildFinishedTodayItems,
  categoryHueOf,
  clockTime,
  formatMins,
  formatUsd,
  resolveInlinePrompt,
  sameClusterSessionProjections,
  selectClusterSessionProjections,
} from './cluster-format.ts'
import { basenameOf, buildQueueItems } from './cluster-graph-queue.ts'
import { workAgentName, workName, workQueueRows, workRecords } from './work-set.ts'
import type { SwarmWorkItem } from './work-types.ts'
import {
  OTHER_WORK, agentRuns, laneSegments, missionTasks, openRequestOf, requestOfRun, resolveAgentWork,
  type ClusterMissionRef,
} from './cluster-work.ts'
import type {
  ClusterAgentActivity,
  ClusterAgentItem,
  ClusterAgentState,
  ClusterAgentStep,
  ClusterFinishedItem,
  ClusterLaneDependency,
  ClusterMissionGroup,
  ClusterQueueItem,
  ClusterRosterSnapshot,
  ClusterSessionProjectionSlice,
  ClusterZoomWindow,
} from './cluster-types.ts'

export { sameClusterSessionProjections, selectClusterSessionProjections }

const ZOOM_MS: Readonly<Record<ClusterZoomWindow, number>> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
}

const UUID_FOLDER = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu

/** Future horizon ratio right of the `Now` line (50 / 70 of total width). */
export const LIVE_NOW_RATIO = 50 / 70

/** Complete derived view consumed by `SwarmPage` and its three tabs. */
export interface ClusterDerivedView {
  /** Reconciled invocations shared by the lanes, graph and figures. */
  readonly records: readonly OrgRunRecord[]
  readonly counts: { readonly waiting: number; readonly working: number; readonly free: number; readonly error: number }
  readonly windowStartMs: number
  readonly windowEndMs: number
  readonly nowMs: number
  readonly rulerTicks: readonly { readonly pct: number; readonly label: string }[]
  readonly allAgents: readonly ClusterAgentItem[]
  /** Missions with an agent that works or waits, in the order of the lanes. */
  readonly missions: readonly ClusterMissionGroup[]
  readonly freeAgents: readonly ClusterAgentItem[]
  readonly finishedToday: readonly ClusterFinishedItem[]
  readonly selectedAgent: ClusterAgentItem | undefined
  readonly queueItems: readonly ClusterQueueItem[]
  /** Open items of the set that no agent is assigned to. */
  readonly unassigned: readonly SwarmWorkItem[]
}

/** Inputs required by {@link deriveClusterView}. */
export interface DeriveClusterViewInput {
  readonly model: SwarmViewModel
  readonly org: OrgSnapshot
  readonly sessionProjections: Readonly<Record<string, ClusterSessionProjectionSlice>>
  readonly statusRunningById: Readonly<Record<string, boolean>>
  readonly roster: ClusterRosterSnapshot | null
  readonly activities: readonly ClusterAgentActivity[]
  readonly fleet: HarnessFleetState
  readonly zoomWindow: ClusterZoomWindow
  readonly statusFilter: 'all' | 'waiting' | 'working' | 'free'
  readonly selectedAgentId: string | null
  readonly queueOrder: readonly string[]
  readonly sessionScoped: boolean
  readonly activeLeadSessionId: SessionId | null
  readonly readOnly: boolean
  readonly nowMs: number
  readonly t: TranslateNS<typeof NS>
  /** The scoped work set of the Host: lanes, figures, finished cards, and the queue count its items and no other record. */
  readonly work: readonly SwarmWorkItem[]
}

/** Steps between the times on the axis, in minutes. */
const AXIS_STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720]

/**
 * Pick round clock times for the axis.
 * @param from - start of the shown window.
 * @param to - end of the shown window.
 * @returns at most six local times on a full step, away from both edges.
 */
function roundTimes(from: number, to: number): number[] {
  const step = (AXIS_STEPS.find(minutes => (to - from) / (minutes * 60_000) <= 6) ?? 720) * 60_000
  const start = new Date(from)
  start.setHours(0, 0, 0, 0)
  const times: number[] = []
  for (let at = start.getTime(); at < to; at += step) if (at > from + (to - from) * 0.04 && at < to - (to - from) * 0.07) times.push(at)
  return times
}

/**
 * Derive all synchronized `Live`, `Map`, `Queue`, and Detail panel models for one render frame.
 * @param input - Live stores, projections, zoom/filter choices, and translator.
 * @returns Unified {@link ClusterDerivedView}.
 */
export function deriveClusterView(input: DeriveClusterViewInput): ClusterDerivedView {
  const {
    model, org, sessionProjections, statusRunningById, roster, activities, fleet,
    zoomWindow, statusFilter, selectedAgentId, queueOrder,
    sessionScoped, activeLeadSessionId, readOnly, nowMs, t, work: items,
  } = input

  const pastSpanMs = ZOOM_MS[zoomWindow]
  const totalWindowMs = Math.round(pastSpanMs / LIVE_NOW_RATIO)
  const windowStartMs = nowMs - pastSpanMs
  const windowEndMs = windowStartMs + totalWindowMs

  const rulerTicks = roundTimes(windowStartMs, windowEndMs).filter(at => Math.abs(at - nowMs) > totalWindowMs * 0.08).map(at => ({
    pct: (at - windowStartMs) / totalWindowMs * 100,
    label: clockTime(new Date(at)).slice(0, 5),
  }))

  const rosterByResident = new Map((roster?.agents ?? []).map(a => [a.residentId, a]))
  const activityByResident = new Map(activities.map(a => [a.residentId, a]))
  const personById = new Map(org.people.map(p => [p.id, p]))
  const projectById = new Map((org.projects ?? []).map(p => [p.id, p]))
  const missionRefs = new Map<string, ClusterMissionRef>()
  const inboxByAgent = new Map<string, OrgInboxRecord[]>()
  for (const item of org.inbox ?? []) {
    if (item.agent === undefined) continue
    const list = inboxByAgent.get(item.agent)
    if (list === undefined) inboxByAgent.set(item.agent, [item])
    else list.push(item)
  }

  const records = workRecords(items, org.runs ?? [], t)
  const agents: SwarmAgentNode[] = model.agents.filter(a => a.actorKind !== 'human')
  const bound = new Set([
    ...org.workSessions.filter(ws => ws.status !== 'closed').flatMap(ws => ws.sessionId ?? []),
    ...agents.flatMap(a => a.sessionId ?? []),
  ])
  // Every agent with work has a row, also the built-in agent, CLI workers, and agents outside the organization.
  for (const item of items) {
    if (item.agentId === '' || agents.some(a => a.residentId === item.agentId || a.id === item.agentId)) continue
    const name = workAgentName(item, t)
    agents.push({
      id: item.agentId as SessionId, name, displayName: name, avatarSeed: item.agentId,
      role: 'teammate', phase: 'active', status: 'inactive', machineState: 'idle', loopPhase: 'observe',
      iteration: 1, assignedTasks: [], waitingItems: [], tools: [], tokenIn: 0, tokenOut: 0, fromOrg: false, inActiveSwarm: false,
    })
  }
  const allAgents: ClusterAgentItem[] = agents.map((agent) => {
    const own = items.filter(item => item.agentId === (agent.residentId ?? agent.id) || item.agentId === agent.id)
    const busyItem = own.find(item => item.state === 'running')
    const askingItem = own.find(item => item.state === 'waiting')
    const resident = agent.residentId === undefined ? undefined : rosterByResident.get(agent.residentId)
    const activity = agent.residentId === undefined ? undefined : activityByResident.get(agent.residentId)
    const person = agent.residentId === undefined ? undefined : personById.get(agent.residentId)
    const sessions = org.workSessions.filter(ws => agent.residentId !== undefined
      && (ws.agent ?? ws.agentId) === agent.residentId && ws.status !== 'closed')
    const sessionIds = new Set(sessions.flatMap(ws => ws.sessionId ?? []))
    if (agent.sessionId !== undefined) sessionIds.add(agent.sessionId)
    if (activity?.sessionId !== undefined) sessionIds.add(activity.sessionId)
    const runningSession = [...sessionIds].find(id => statusRunningById[id] ?? sessionProjections[id]?.running)
    const workSession = sessions.find(ws => ws.sessionId === runningSession && runningSession !== undefined)
      ?? sessions.find(ws => ws.sessionId === agent.sessionId) ?? sessions[0]
    // Messages and Stop go to the Session of the run that is going on, not to a newer Session of the same agent.
    const activeRun = agentRuns(agent, org).find(run => run.status === 'running')
    const runSessionId = activeRun?.session
    const boundSessionId = (runSessionId as SessionId | undefined)
      ?? (runningSession as SessionId | undefined)
      ?? agent.sessionId
      ?? ((busyItem ?? askingItem)?.sessionId as SessionId | undefined)
      ?? (workSession?.sessionId as SessionId | undefined)
    const proj = boundSessionId === undefined ? undefined : sessionProjections[boundSessionId]
    const request = agent.residentId === undefined
      ? undefined
      : openRequestOf(inboxByAgent.get(agent.residentId) ?? [], activeRun)
    const work = resolveAgentWork(agent, org, request, model, boundSessionId, proj?.title ?? workSession?.title)
    const { currentRun, lastRun, task: activeTask } = work
    const ownRuns = fleet.runs.filter(
      r => r.sessionId !== undefined && bound.has(r.sessionId)
        ? r.sessionId === boundSessionId || sessionIds.has(r.sessionId)
        : r.harnessId === agent.id,
    )
    const liveRun = ownRuns.find(r => r.status === 'running') ?? ownRuns.find(r => r.status === 'queued' || r.status === 'paused')
    const fleetRun = liveRun ?? ownRuns[0]
    const prompt = resolveInlinePrompt(agent, request, proj, currentRun ?? lastRun, { ...fleet, runs: ownRuns })
    const paused = resident?.paused === true || person?.paused === true || activity?.state === 'paused'
    const frozen = resident?.frozen === true || activity?.state === 'refused'
    const live = boundSessionId === undefined ? undefined : statusRunningById[boundSessionId] ?? proj?.running
    // A configured agent is doing exactly what the shared agent state says; stored runs never keep it working.
    const isRunning = activity !== undefined
      ? activity.state === 'working'
      : busyItem !== undefined || runningSession !== undefined || currentRun !== undefined || fleetRun?.status === 'running'
        || (live ?? (agent.status === 'provisioning' || (agent.status === 'running' && agent.inActiveSwarm)))

    // An open request holds up only the Session and task it came from; another run of the agent goes on meanwhile.
    const worksElsewhere = currentRun !== undefined && request !== undefined && !requestOfRun(request, currentRun)
    const state: ClusterAgentState = !isRunning && (agent.status === 'failed' || fleetRun?.status === 'failed')
      ? 'error'
      : activity?.waiting === true || askingItem !== undefined || (prompt !== undefined && !worksElsewhere) || (!worksElsewhere && agent.machineState === 'waiting') || (live === undefined && workSession?.status === 'waiting')
        ? 'waiting'
        : isRunning
          ? 'working'
          : paused || frozen
            ? 'paused'
            : 'free'

    // An agent's steps are its items, named after the work.
    const recorded = own.flatMap((item) => {
      if (item.runs.length === 0) return []
      const endMs = item.runs.at(-1)?.endMs
      return [{
        id: item.id, label: workName(item, t),
        status: item.state === 'running' ? 'running' as const : item.state === 'failed' ? 'error' as const : 'ok' as const,
        startMs: item.runs[0]?.startMs ?? item.updatedAt,
        ...(endMs === undefined ? {} : {
          endMs,
          // Time at work. A Session that rests between two runs is not working in between.
          tookMs: item.runs.reduce((sum, run) => sum + Math.max(0, (run.endMs ?? run.startMs) - run.startMs), 0),
        }),
      }]
    }).toSorted((a, b) => a.startMs - b.startMs)
    const subtitle = (state === 'waiting' ? prompt?.title : undefined)
      ?? (state === 'working' && busyItem !== undefined ? workName(busyItem, t) : undefined)
      ?? (state === 'working' ? currentRun?.title ?? liveRun?.label ?? proj?.title ?? activity?.task?.title ?? workSession?.title : undefined)
      ?? (state === 'free' || state === 'paused' ? undefined : activeTask?.title)
      ?? agent.assignedTasks.find(tk => tk.status === 'in_progress')?.subject
      ?? (paused ? t('cluster.pausedState') : frozen ? t('cluster.frozenState') : (agent.roleTitle ?? t('cluster.idle')))
    const segments = laneSegments({
      agent, work, steps: recorded, blocks: org.blocks ?? [],
      runs: records.filter(run => run.agent === (agent.residentId ?? agent.id) || run.agent === agent.id),
      working: state === 'working', waiting: state === 'waiting',
      ...(request?.at === undefined ? {} : { waitingSince: request.at }),
      currentTitle: subtitle, waitingLabel: t('cluster.yourTurn'), windowStartMs, windowEndMs, nowMs,
    })

    const steps: ClusterAgentStep[] = []
    if ((proj?.todos.length ?? 0) > 0 && proj !== undefined) {
      for (const [i, td] of proj.todos.entries()) {
        steps.push({
          id: `todo:${i}`,
          label: td.content,
          state: td.status === 'completed' ? 'done' : td.status === 'in_progress' ? 'running' : 'pending',
        })
      }
    } else {
      for (const step of recorded.slice(-4)) {
        const meta = formatMins(step.tookMs, t)
        // The record of a run that still goes on can already be closed; the run itself says it is not done.
        const goingOn = isRunning && (step.status === 'running' || step.label === currentRun?.title)
        const state = step.status === 'error' ? 'error' : goingOn ? 'running' : 'done'
        steps.push({ id: `step:${step.id}`, label: step.label, state, ...(meta === undefined ? {} : { meta }) })
      }
      for (const tk of agent.assignedTasks) {
        if (steps.some(s => s.label === tk.subject)) continue
        steps.push({
          id: `task:${tk.id}`,
          label: tk.subject,
          state: tk.status === 'completed' ? 'done' : tk.status === 'in_progress' ? 'running' : 'pending',
        })
      }
    }
    if (prompt !== undefined) {
      steps.push({ id: `prompt:${prompt.id}`, label: prompt.title, state: 'waiting', meta: t('cluster.yourTurnLower') })
    }

    const outputLines: string[] = []
    if (fleetRun?.outputPreview !== undefined && fleetRun.outputPreview.trim() !== '') {
      outputLines.push(...fleetRun.outputPreview.trim().split('\n').slice(-4))
    } else if (lastRun?.result?.tests !== undefined) {
      const tst = lastRun.result.tests
      if (tst.command !== undefined) outputLines.push(`$ ${tst.command}`)
      outputLines.push(tst.failed > 0
        ? `✕ ${t('cluster.testsFailed', { passed: String(tst.passed), failed: String(tst.failed) })}`
        : `✓ ${t('cluster.testsPassed', { passed: String(tst.passed) })}`)
    } else if (lastRun?.result?.summary !== undefined && lastRun.result.summary.trim() !== '') {
      outputLines.push(...lastRun.result.summary.trim().split('\n').slice(0, 3))
    } else {
      for (const step of recorded.slice(-3)) {
        const took = formatMins(step.tookMs, t)
        const mark = step.status === 'error' ? '✕' : isRunning && (step.status === 'running' || step.label === currentRun?.title) ? '›' : '✓'
        outputLines.push(`${mark} ${step.label}${took === undefined ? '' : ` (${took})`}`)
      }
    }

    const projectLabel = activeTask?.project !== undefined
      ? projectById.get(activeTask.project)?.name
      : lastRun?.project !== undefined
        ? projectById.get(lastRun.project)?.name
        : undefined
    // A Session without a chosen folder works in one named by its identity, which says nothing to a person.
    const folder = basenameOf(proj?.cwd)
    const worksIn = [folder === undefined || UUID_FOLDER.test(folder) ? projectLabel : folder, fleetRun?.worktreeBranch].filter(Boolean).join(', ') || undefined

    // The roster also reports zero where nothing was priced, so only a positive amount is a recorded cost.
    const spendUsd = [resident?.dailySpendUsd, fleetRun?.telemetry.costUsd].find(amount => amount !== undefined && amount > 0)
    const budgetUsd = resident?.dailyBudgetUsd
    const costLabel = spendUsd !== undefined
      ? (budgetUsd !== undefined && budgetUsd > 0
        ? t('cluster.costOfBudget', { spent: formatUsd(spendUsd), budget: formatUsd(budgetUsd) })
        : formatUsd(spendUsd))
      : undefined
    const costShare = spendUsd !== undefined && budgetUsd !== undefined && budgetUsd > 0 ? spendUsd / budgetUsd : undefined
    const nodeTokens = agent.tokenIn + agent.tokenOut
    const totalTok = (proj?.totalTokens ?? nodeTokens) || ownRuns.reduce((sum, run) => sum + run.telemetry.totalTokens, 0)
    // A session without a model call reports zero; that is no recorded use.
    const tokenLabel = totalTok > 0
      ? [
        t('cluster.tokens', { count: totalTok >= 1_000 ? `${(totalTok / 1_000).toFixed(1)}k` : String(totalTok) }),
        ...(proj?.steps === undefined ? [] : [t('cluster.stepCount', { count: String(proj.steps) })]),
      ].join(' · ')
      : undefined

    if (state !== 'free' && state !== 'paused') missionRefs.set(work.mission.key, work.mission)
    const effectiveModel = proj?.model ?? resident?.model ?? agent.model
    const effectiveCtx = proj?.contextFillRatio

    return {
      id: agent.id,
      ...(agent.residentId === undefined ? {} : { residentId: agent.residentId }),
      ...(boundSessionId === undefined ? {} : { sessionId: boundSessionId }),
      // Only a member's own Session of the shown team belongs to its lead; other agents are listed next to the team.
      ...(activeLeadSessionId === null || boundSessionId === undefined || boundSessionId !== agent.sessionId
        ? {}
        : { leadSessionId: activeLeadSessionId }),
      // Messages go to this run, so an ended one is not named.
      ...(liveRun === undefined ? {} : { fleetRunId: liveRun.runId }),
      ...(currentRun === undefined ? {} : { runId: currentRun.id }),
      avatarSeed: agent.avatarSeed, name: agent.displayName,
      ...(agent.roleTitle === undefined ? {} : { roleTitle: agent.roleTitle }),
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
      ...(agent.teamId === undefined ? {} : { teamId: agent.teamId }),
      ...(agent.teamName === undefined ? {} : { teamName: agent.teamName }),
      state, paused, frozen, subtitle,
      ...(state === 'free' || state === 'paused' ? {} : { missionId: work.mission.key }),
      ...(activeTask === undefined ? {} : { taskId: activeTask.id }),
      segments, ...(prompt === undefined ? {} : { prompt }), outputLines, steps,
      ...(worksIn === undefined ? {} : { worksIn }),
      ...(costLabel === undefined ? {} : { costLabel }),
      ...(tokenLabel === undefined ? {} : { tokenLabel }),
      ...(effectiveCtx === undefined ? {} : { contextFillRatio: effectiveCtx }),
      ...(proj?.projectedTokens === undefined || proj.contextWindow === undefined
        ? {}
        : { contextUse: { used: proj.projectedTokens, window: proj.contextWindow } }),
      ...(costShare === undefined ? {} : { costShare }),
      canStop: !readOnly && state === 'working' && (boundSessionId !== undefined || currentRun !== undefined || fleetRun !== undefined),
      canPause: !readOnly && agent.residentId !== undefined,
    }
  })

  const counts = {
    waiting: allAgents.filter(a => a.state === 'waiting').length,
    working: allAgents.filter(a => a.state === 'working').length,
    free: allAgents.filter(a => a.state === 'free' || a.state === 'paused').length,
    error: allAgents.filter(a => a.state === 'error').length,
  }

  const matchesFilter = (agent: ClusterAgentItem): boolean => {
    if (statusFilter === 'all') return true
    if (statusFilter === 'free') return agent.state === 'free' || agent.state === 'paused'
    return agent.state === statusFilter
  }

  const busyAgents = allAgents.filter(a => a.state !== 'free' && a.state !== 'paused' && matchesFilter(a))
  const freeAgents = allAgents.filter(a => (a.state === 'free' || a.state === 'paused') && matchesFilter(a))

  const missionBuckets = new Map<string, ClusterAgentItem[]>()
  for (const agent of busyAgents) {
    if (agent.missionId === undefined) continue
    const list = missionBuckets.get(agent.missionId)
    if (list === undefined) missionBuckets.set(agent.missionId, [agent])
    else list.push(agent)
  }

  const memberNames = new Map<string, string>(model.agents.map(agent => [agent.id, agent.name]))
  const answersTo = (agent: ClusterAgentItem, name: string): boolean =>
    agent.name === name || agent.residentId === name || memberNames.get(agent.id) === name

  const missionGroup = (ref: ClusterMissionRef, members: readonly ClusterAgentItem[]): ClusterMissionGroup => {
    const { done, total } = missionProgress(ref, members, model, org)
    const title = ref.key === OTHER_WORK ? t('cluster.otherWork') : ref.title
    const dependencies: ClusterLaneDependency[] = model.handoffs.flatMap((ho) => {
      const from = members.find(m => ho.ends === undefined ? answersTo(m, ho.fromAgent) : m.id === ho.ends.from)
      const to = members.find(m => ho.ends === undefined ? answersTo(m, ho.toAgent) : m.id === ho.ends.to)
      if (from === undefined || to === undefined || from.id === to.id) return []
      if (ho.timestamp < windowStartMs || ho.timestamp > nowMs) return []
      return [{ id: ho.id, fromAgentId: from.id, fromMs: ho.timestamp, toAgentId: to.id, toMs: ho.timestamp }]
    })
    const ownerId = ref.ownerId
    const owner = ownerId === undefined ? undefined : personById.get(ownerId) ?? model.owners.find(entry => entry.id === ownerId)
    const leadSid = members.find(member => member.leadSessionId !== undefined)?.leadSessionId
    return {
      id: ref.key, title, goalText: ref.goalText ?? title, hue: categoryHueOf(ref.projectId ?? ref.key), iconKind: ref.icon,
      doneSteps: done, totalSteps: total,
      ...(leadSid === undefined ? {} : { leadSessionId: leadSid }),
      ...(owner === undefined ? {} : { ownerName: owner.name, ownerId: owner.id }),
      ...(ref.projectId === undefined ? {} : { projectId: ref.projectId }),
      ...(ref.waveId === undefined ? {} : { waveId: ref.waveId }),
      agents: members, dependencies,
    }
  }
  const missions = [...missionBuckets].flatMap(([key, members]) => {
    const ref = missionRefs.get(key)
    return ref === undefined ? [] : [missionGroup(ref, members)]
  })
  // One card per item: its latest finished invocation. Records of one item are listed latest first.
  const carded = new Set<string | undefined>()
  const cards = records.filter((run) => {
    const item = run.id.split('#')[0]
    if (run.status !== 'done' || carded.has(item)) return false
    carded.add(item)
    return true
  })
  const finishedToday = buildFinishedTodayItems({ ...org, runs: cards }, allAgents, nowMs, t)

  const selectedAgent = (selectedAgentId === null ? undefined : allAgents.find(a => a.id === selectedAgentId))
    ?? busyAgents[0]
    ?? allAgents[0]
  // Workers are items of the set, so the task rows take no run of the fleet.
  const taskRows = buildQueueItems(model, org, allAgents, { ...fleet, runs: [] }, queueOrder, sessionScoped, readOnly, t)
  const queueItems = workQueueRows(taskRows, items, t)
  const unassigned = items.filter(item => item.agentId === '' && item.state !== 'done' && item.state !== 'failed' && item.state !== 'stopped')

  return {
    records, counts, windowStartMs, windowEndMs, nowMs, rulerTicks,
    allAgents, missions, freeAgents, finishedToday, selectedAgent, queueItems, unassigned,
  }
}

function missionProgress(
  ref: ClusterMissionRef, members: readonly ClusterAgentItem[], model: SwarmViewModel, org: OrgSnapshot,
): { readonly done: number; readonly total: number } {
  if (ref.projectId !== undefined) {
    const tasks = missionTasks(org, ref.projectId)
    return { done: tasks.filter(tk => tk.status === 'done').length, total: tasks.length }
  }
  const wave = model.waves.find(entry => entry.id === ref.waveId)
  if (wave !== undefined && wave.taskIds.length > 0) {
    const ids = new Set<string>(wave.taskIds)
    return { done: model.tasks.filter(tk => ids.has(tk.id) && tk.status === 'completed').length, total: ids.size }
  }
  const steps = members.flatMap(member => member.steps)
  return { done: steps.filter(step => step.state === 'done').length, total: steps.length }
}
